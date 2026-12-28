import java.util.zip.ZipFile

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

val apiBase = providers.gradleProperty("apiBase").orNull
val benchmark = providers.gradleProperty("benchmark").isPresent

check(!benchmark || apiBase?.matches(Regex("http://localhost:\\d{1,5}")) == true) {
    "-Pbenchmark builds talk to a stub: add -PapiBase=http://localhost:8787"
}

fun git(vararg args: String): String = providers.exec { commandLine("git", "-C", rootDir.path, *args) }.standardOutput.asText.get().trim()

val benchmarkOf =
    if (benchmark) git("rev-parse", "--short=8", "HEAD") + (if (git("status", "--porcelain").isEmpty()) "" else "+edits") else ""

android {
    namespace = "sh.rcn.terminus"
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }

    defaultConfig {
        applicationId = "sh.rcn.terminus"
        minSdk = 31
        targetSdk = 37
        versionCode = 75
        versionName = "3.12.2"
        buildConfigField("boolean", "FIXED_SERVER", "false")
    }

    flavorDimensions += "channel"
    productFlavors {
        create("stable") {
            dimension = "channel"
            site("https://terminus.run", "sh.rcn.terminus", "terminus")
            buildConfigField("boolean", "HTTP3", "false")
        }
        create("beta") {
            dimension = "channel"
            applicationIdSuffix = ".beta"
            site("https://beta.terminus.run", "sh.rcn.terminus.beta", "terminus beta")
            buildConfigField("boolean", "HTTP3", "true")
            providers.gradleProperty("betaVersion").orNull?.let { versionName = it }
            providers.gradleProperty("betaCode").orNull?.let { versionCode = it.toInt() }
        }
    }

    val keystore = providers.gradleProperty("TERMINUS_KEYSTORE").orNull
    signingConfigs {
        if (keystore != null) {
            create("release") {
                storeFile = file(keystore)
                storePassword = providers.gradleProperty("TERMINUS_KEYSTORE_PASSWORD").get()
                keyAlias = providers.gradleProperty("TERMINUS_KEY_ALIAS").get()
                keyPassword = providers.gradleProperty("TERMINUS_KEY_PASSWORD").get()
            }
        }
    }

    buildTypes {
        debug {
            buildConfigField("boolean", "LOG_WAITS", "true")
            buildConfigField("String", "BENCHMARK_OF", "\"$benchmarkOf\"")
            if (benchmark) {
                isDebuggable = false
                isMinifyEnabled = true
                isShrinkResources = true
                proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            }
        }
        release {
            buildConfigField("boolean", "LOG_WAITS", "false")
            buildConfigField("String", "BENCHMARK_OF", "\"\"")
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.findByName("release")
        }
    }
    for (dir in listOf("fixtures/setup", "licences/shared", "licences/android")) {
        sourceSets.getByName("main").assets.directories.add(rootDir.resolve("../../$dir").path)
    }
    testOptions {
        unitTests {
            isIncludeAndroidResources = true
            isReturnDefaultValues = true
            all { it.maxParallelForks = (Runtime.getRuntime().availableProcessors() / 2).coerceIn(1, 4) }
        }
    }
    lint { ignoreTestSources = true }
    bundle {
        language { enableSplit = false }
    }
    val buildingBundle = gradle.startParameter.taskNames.any { it.contains("bundle", ignoreCase = true) }
    splits {
        abi {
            isEnable = !buildingBundle
            reset()
            include("arm64-v8a", "armeabi-v7a", "x86_64")
            isUniversalApk = false
        }
    }
    packaging {
        jniLibs { useLegacyPackaging = true }
    }
    buildFeatures {
        compose = true
        buildConfig = true
        resValues = true
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

androidComponents {
    onVariants(selector().withBuildType("debug")) { variant ->
        if (apiBase != null) {
            for (field in if (benchmark) listOf("API_BASE", "SERVERS") else listOf("API_BASE")) variant.buildConfigFields?.put(
                field,
                com.android.build.api.variant.BuildConfigField("String", "\"$apiBase\"", "-PapiBase"),
            )
            variant.buildConfigFields?.put(
                "FIXED_SERVER",
                com.android.build.api.variant.BuildConfigField("boolean", "true", "-PapiBase"),
            )
        }
    }
}

val largestApkKb = mapOf("whole APK" to 12_500L, "dex" to 6_080L, "native libraries" to 5_150L, "resources" to 1_090L)

abstract class CheckApkSize : DefaultTask() {
    @get:InputDirectory @get:PathSensitive(PathSensitivity.RELATIVE) abstract val apks: DirectoryProperty

    @get:Input abstract val largestKb: MapProperty<String, Long>

    @TaskAction
    fun check() {
        val apk = apks.get().asFile.walk().single { it.name.endsWith(".apk") && "arm64-v8a" in it.name }
        val entries = ZipFile(apk).use { zip -> zip.entries().toList() }
        fun kb(part: (String) -> Boolean) = entries.filter { part(it.name) }.sumOf { it.compressedSize } / 1_000
        val sizes =
            mapOf(
                "whole APK" to apk.length() / 1_000,
                "dex" to kb { it.endsWith(".dex") },
                "native libraries" to kb { it.startsWith("lib/") },
                "resources" to kb { it.startsWith("res/") || it == "resources.arsc" },
            )
        for ((part, size) in sizes) logger.lifecycle("$part: $size kB of ${largestKb.get().getValue(part)}")
        val over = sizes.filter { (part, size) -> size > largestKb.get().getValue(part) }
        if (over.isNotEmpty()) {
            throw GradleException(
                "${apk.name} is too big (${over.keys.joinToString()}). Find what grew, or raise largestApkKb in app/build.gradle.kts and say why in the commit."
            )
        }
    }
}

androidComponents {
    onVariants(selector().withBuildType("release")) { variant ->
        tasks.register<CheckApkSize>("check${variant.name.replaceFirstChar(Char::uppercase)}Size") {
            group = "verification"
            description = "Fails if the arm64 APK a phone downloads, or a part of it, is larger than largestApkKb."
            apks.set(variant.artifacts.get(com.android.build.api.artifact.SingleArtifact.APK))
            largestKb.set(largestApkKb)
        }
    }
}

fun com.android.build.api.dsl.ApplicationProductFlavor.site(site: String, packageName: String, name: String) {
    buildConfigField("String", "SITE", "\"$site\"")
    buildConfigField("String", "API_BASE", "\"$site\"")
    buildConfigField("String", "LINK_BASE", "\"$site\"")
    buildConfigField("String", "SERVERS", "\"$site\"")
    manifestPlaceholders["siteHost"] = site.removePrefix("https://")
    resValue("string", "app_name", name)
    for ((field, value) in firebaseConfig(project.file("google-services.json"), packageName)) buildConfigField(
        "String",
        field,
        "\"$value\"",
    )
}

fun firebaseConfig(json: File, packageName: String): Map<String, String> {
    val empty = mapOf("FIREBASE_APP_ID" to "", "FIREBASE_API_KEY" to "", "FIREBASE_PROJECT_ID" to "", "FIREBASE_SENDER_ID" to "")
    if (!json.exists()) return empty
    @Suppress("UNCHECKED_CAST") val root = groovy.json.JsonSlurper().parse(json) as Map<String, Any?>
    val project = root["project_info"] as Map<String, Any?>
    val client =
        (root["client"] as List<Map<String, Any?>>).firstOrNull {
            ((it["client_info"] as Map<String, Any?>)["android_client_info"] as Map<String, Any?>)["package_name"] == packageName
        } ?: return empty
    val values =
        mapOf(
                "FIREBASE_APP_ID" to (client["client_info"] as Map<String, Any?>)["mobilesdk_app_id"],
                "FIREBASE_API_KEY" to (client["api_key"] as List<Map<String, Any?>>?)?.firstOrNull()?.get("current_key"),
                "FIREBASE_PROJECT_ID" to project["project_id"],
                "FIREBASE_SENDER_ID" to project["project_number"],
            )
            .mapValues { it.value?.toString().orEmpty() }
    return if (values.values.any { it.isEmpty() }) empty else values
}

dependencyLocking {
    lockAllConfigurations()
}

tasks.withType<Test>().configureEach {
    inputs.dir(rootDir.resolve("../../fixtures")).withPathSensitivity(PathSensitivity.RELATIVE).withPropertyName("sharedFixtures")
    inputs.dir(rootDir.resolve("../../licences")).withPathSensitivity(PathSensitivity.RELATIVE).withPropertyName("licences")
    inputs
        .file(rootDir.resolve("../api/src/timings-contract.ts"))
        .withPathSensitivity(PathSensitivity.RELATIVE)
        .withPropertyName("timingsContract")
    inputs
        .files(rootDir.resolve("../api/data/stops.json"), rootDir.resolve("../api/data/shapes.json"))
        .withPathSensitivity(PathSensitivity.RELATIVE)
        .withPropertyName("campusData")
    inputs.dir("src/main/res").withPathSensitivity(PathSensitivity.RELATIVE).withPropertyName("resources")
    inputs.dir("src/main/java").withPathSensitivity(PathSensitivity.RELATIVE).withPropertyName("sources")
}

configurations.configureEach {
    exclude(group = "org.jetbrains.kotlin", module = "kotlin-stdlib-common")
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.material3)
    implementation(libs.compose.ui)
    implementation(libs.compose.ui.tooling.preview)
    debugImplementation(libs.compose.ui.tooling)
    implementation(libs.glance.appwidget)
    implementation(libs.glance.material3)
    implementation(libs.work.runtime)
    implementation(libs.zxing.core)
    implementation(libs.maplibre.compose)
    runtimeOnly(libs.maplibre.compose.runtime)
    implementation(platform(libs.firebase.bom))
    implementation(libs.firebase.messaging)
    implementation(libs.androidx.fragment)
    testImplementation(libs.junit)
    testImplementation(libs.org.json)

    constraints {
        "androidLintTool"("org.bouncycastle:bcprov-jdk18on:1.87") {
            because("GHSA-9pwp-9qqc-pr26, GHSA-qp49-qgx5-5m26, GHSA-c3fc-8qff-9hwx")
        }
        "androidLintTool"("org.bouncycastle:bcpkix-jdk18on:1.87") { because("GHSA-wg6q-6289-32hp; matches bcprov") }
        "androidLintTool"("org.bouncycastle:bcutil-jdk18on:1.87") { because("matches bcprov") }
        "androidLintTool"("org.apache.commons:commons-lang3:3.22.0") { because("GHSA-j288-q9x7-2f5v") }
        "androidLintTool"("org.apache.httpcomponents:httpclient:4.5.14") { because("GHSA-7r82-7xv7-xcpj") }
    }
}

tasks.register("resolveAll") {
    description = "Resolves every resolvable configuration, to write gradle.lockfile and verification-metadata.xml."
    notCompatibleWithConfigurationCache("reads the project's configurations when it runs")
    doLast {
        configurations
            .filter { it.isCanBeResolved }
            .forEach { configuration ->
                val failed =
                    configuration.incoming.resolutionResult.allDependencies.filterIsInstance<
                        org.gradle.api.artifacts.result.UnresolvedDependencyResult
                    >()
                check(failed.isEmpty()) { "${configuration.name}: ${failed.joinToString { "${it.attempted}: ${it.failure.message}" }}" }
                configuration.incoming.artifactView { lenient(true) }.files.files
            }
    }
}

val ktfmt = configurations.create("ktfmt")

dependencies {
    ktfmt(libs.ktfmt)
}

fun registerKtfmt(name: String, description: String, vararg flags: String) =
    tasks.register<JavaExec>(name) {
        group = "formatting"
        this.description = description
        classpath = ktfmt
        mainClass.set("com.facebook.ktfmt.cli.Main")
        val sources =
            fileTree(rootDir) {
                include("**/*.kt", "**/*.kts")
                exclude("**/build/**", ".gradle/**", ".kotlin/**")
            }
        val options = listOf("--kotlinlang-style", "--enable-editorconfig", "--quiet") + flags
        argumentProviders.add(CommandLineArgumentProvider { options + sources.files.map { it.path }.sorted() })
    }

registerKtfmt("ktfmtFormat", "Formats the Kotlin sources and build scripts with ktfmt.")

registerKtfmt("ktfmtCheck", "Fails if ktfmtFormat would change a Kotlin file.", "--dry-run", "--set-exit-if-changed")
