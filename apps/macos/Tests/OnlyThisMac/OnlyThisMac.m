#import "OnlyThisMac.h"
#import <objc/runtime.h>
#import <stdatomic.h>

static atomic_int refused;
static NSArray<Class> *systemProtocols;

static NSURLSessionConfiguration *guarded(NSURLSessionConfiguration *configuration) {
    NSURLSessionConfiguration *copy = configuration.identifier ? NSURLSessionConfiguration.ephemeralSessionConfiguration : [configuration copy];
    NSMutableArray<Class> *classes = [copy.protocolClasses ?: @[] mutableCopy];
    [classes removeObject:OnlyThisMac.class];
    NSUInteger system = [classes indexOfObjectPassingTest:^BOOL(Class each, NSUInteger index, BOOL *stop) {
        return [systemProtocols containsObject:each];
    }];
    [classes insertObject:OnlyThisMac.class atIndex:system == NSNotFound ? classes.count : system];
    copy.protocolClasses = classes;
    return copy;
}

static void guardEverySession(void) {
    SEL plain = @selector(sessionWithConfiguration:);
    Method one = class_getClassMethod(NSURLSession.class, plain);
    NSURLSession *(*makePlain)(id, SEL, id) = (void *)method_getImplementation(one);
    method_setImplementation(one, imp_implementationWithBlock(^(id type, NSURLSessionConfiguration *configuration) {
        return makePlain(type, plain, guarded(configuration));
    }));

    SEL full = @selector(sessionWithConfiguration:delegate:delegateQueue:);
    Method two = class_getClassMethod(NSURLSession.class, full);
    NSURLSession *(*makeFull)(id, SEL, id, id, id) = (void *)method_getImplementation(two);
    method_setImplementation(two, imp_implementationWithBlock(^(id type, NSURLSessionConfiguration *configuration, id delegate, id queue) {
        return makeFull(type, full, guarded(configuration), delegate, queue);
    }));
}

static void failTheRun(void) {
    int count = atomic_load(&refused);
    if (count == 0) return;
    fflush(NULL);
    dprintf(STDERR_FILENO, "error: this run failed: its tests sent %d request%s to a server that is not this Mac. Each was stopped and is named above.\n",
            count, count == 1 ? "" : "s");
    _exit(1);
}

__attribute__((constructor)) static void start(void) {
    systemProtocols = NSURLSessionConfiguration.ephemeralSessionConfiguration.protocolClasses;
    [NSURLProtocol registerClass:OnlyThisMac.class];
    guardEverySession();
    atexit(failTheRun);
}

@implementation OnlyThisMac

+ (BOOL)canInitWithRequest:(NSURLRequest *)request {
    NSString *host = request.URL.host.lowercaseString;
    return host.length > 0 && ![@[ @"localhost", @"127.0.0.1", @"::1" ] containsObject:host];
}

+ (NSURLRequest *)canonicalRequestForRequest:(NSURLRequest *)request {
    return request;
}

- (void)startLoading {
    atomic_fetch_add(&refused, 1);
    dprintf(STDERR_FILENO, "error: a test sent %s %s to %s, which is not this Mac. Give the request an answer.\n",
            self.request.HTTPMethod.UTF8String, self.request.URL.path.UTF8String, self.request.URL.host.UTF8String);
    [self.client URLProtocol:self didFailWithError:[NSError errorWithDomain:NSURLErrorDomain code:NSURLErrorCannotConnectToHost userInfo:nil]];
}

- (void)stopLoading {
}

@end
