#import <Foundation/Foundation.h>
#import <objc/runtime.h>

typedef void (*RemoveObserver)(id, SEL, id, NSString *, void *);
static RemoveObserver original;

static void guardedRemoveObserver(id window, SEL cmd, id observer, NSString *keyPath, void *context) {
    if (!observer || object_getClass(observer) != objc_lookUpClass("WKWindowVisibilityObserver")) {
        original(window, cmd, observer, keyPath, context);
        return;
    }

    @try {
        original(window, cmd, observer, keyPath, context);
    } @catch (NSException *exception) {
        if (![exception.name isEqualToString:NSRangeException]) {
            @throw;
        }
        NSLog(@"Ataraxia: ignored missing WebKit window observation: %@", exception.reason);
    }
}

void ataraxia_install_webkit_guard(void) {
    Class window = objc_lookUpClass("NSWindow");
    SEL selector = @selector(removeObserver:forKeyPath:context:);
    Method method = class_getInstanceMethod(window, selector);
    if (!method) return;

    original = (RemoveObserver)method_getImplementation(method);
    // Override on NSWindow even when the method is inherited from NSObject.
    class_replaceMethod(window, selector, (IMP)guardedRemoveObserver, method_getTypeEncoding(method));
}
