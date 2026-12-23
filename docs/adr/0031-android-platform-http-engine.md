# The Android app uses the platform's HttpEngine, and HttpURLConnection where there is none

Android's requests went through `HttpURLConnection`, which speaks HTTP/1.1 only: calls sent together each open a connection, and each new connection costs two round trips before the request (TCP, then TLS). It also shares one pool of connections with MapLibre, whose downloads can push the app's out. It was kept because it adds nothing to the APK and behaves the same on every phone.

`Http.open` (`Http.kt`) now gives connections from `android.net.http.HttpEngine`: HTTP/2, so everything the app asks terminus.run shares one connection, in a pool of its own. It is part of Android from 14, and of Android 12 and 13 once their system modules are up to date (S extension 7). A phone without it, or one whose engine fails to start, gets `HttpURLConnection` as before.

Measured on an emulator through the harness's link with real TLS and a 150 ms round trip (ten runs each): Get started to the next screen went from 1,110 to 779 ms, and a first run from 1,602 to 1,272. On Wi-Fi (20 ms) both stayed within a frame or two.

- `HttpEngine.openConnection` returns an `HttpURLConnection`, so `Api.kt` and `MapFiles.kt` read replies as they did, and headers, the 426 and cancelling by `disconnect()` are the same code.
- Its errors are `NetworkException`s; `Http.plain` turns them into the `java.net` ones that `Servers.unreached` and the request log know. Certificates are checked by Android under the app's own network security config with either client.
- It ignores the connect timeout, and the read timeout until the reply starts, so `Http.status` ends a request with no reply within the read timeout, connecting included. A phone with a signal but no way through gives up after 10 s rather than 8, or 7 rather than 2 for a fast request. Once a reply has started the read timeout works, and the deadlines over the whole request (20 s and 9 s) hold.
- Giving up on a request leaves the engine's connection open, and the next request would go down it and fail too: when a phone's connection had gone silent, two requests in a row waited out their 10 s where `HttpURLConnection`, which closes the socket, lost one. So when `Http.status` gives up, the engine that request was opened on is replaced (`EngineClient.gaveUp`), unless it has been already. The platform refuses to shut an engine down while a request runs on it, so the old one is asked every 10 s until its last request has ended.
- It ends open requests when the phone joins another network, so a GET cut off that way is asked once more (`Http.steady`); a save is not repeated.
- It follows no redirects (`EngineClient.open`). Left to itself the engine sends the session token, and a save's body, on to whatever host a redirect names; `HttpURLConnection` follows one too, but leaves the token out for another host and never sends a save again on a 307 or 308. Nothing the app calls answers it with a redirect (an old API path gives an app 426), so one now reads as an error with that status.
- The user agent is set to the system client's, since the API reads the platform from it when `x-terminus-client` is missing.
- HTTP/3 is off: the harness can't measure it, and some networks drop UDP.
- Crash reports keep `HttpURLConnection`, so they still go out if the engine is what crashed. MapLibre has its own client and still uses HTTP/1.1.

OkHttp speaks HTTP/2 on every phone but adds about 161 KB to the download, for phones that are mostly served already. Cronet bundled with the app adds about 3.5 MB.
