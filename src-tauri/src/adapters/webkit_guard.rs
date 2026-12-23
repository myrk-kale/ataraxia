//! WebKit can remove a window observation twice when a webview leaves its window.
//! Keep both the throwing call and its handler in Objective-C. With panic = "abort",
//! an exception crossing even the Rust callback of objc2::exception::catch aborts the app.

#[cfg(target_os = "macos")]
pub fn install() {
    unsafe extern "C" {
        fn ataraxia_install_webkit_guard();
    }

    static INSTALL: std::sync::Once = std::sync::Once::new();
    // SAFETY: install the override only once so it never saves itself as the original.
    INSTALL.call_once(|| unsafe { ataraxia_install_webkit_guard() });
}

#[cfg(not(target_os = "macos"))]
pub fn install() {}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use std::ffi::{CStr, c_void};
    use std::panic::AssertUnwindSafe;

    use objc2::runtime::{AnyClass, AnyObject};
    use objc2::{ClassType, msg_send};
    use objc2_foundation::{NSObject, NSString};

    // The window is only allocated: AppKit wants a real one made on the main thread, which a test
    // does not run on, and removing an observer only touches the object's key-value records.
    fn window() -> &'static AnyObject {
        let class = AnyClass::get(c"NSWindow").expect("AppKit is linked");
        let window: *mut AnyObject = unsafe { msg_send![class, alloc] };
        unsafe { &*window }
    }

    fn observer(name: &CStr) -> &'static AnyObject {
        let class = AnyClass::get(name).unwrap_or(NSObject::class());
        let observer: *mut AnyObject = unsafe { msg_send![class, alloc] };
        unsafe { &*observer }
    }

    fn remove(window: &AnyObject, observer: &AnyObject) -> bool {
        let key = NSString::from_str("contentLayoutRect");
        objc2::exception::catch(AssertUnwindSafe(|| unsafe {
            let nothing: *mut c_void = std::ptr::null_mut();
            let _: () =
                msg_send![window, removeObserver: observer, forKeyPath: &*key, context: nothing];
        }))
        .is_ok()
    }

    #[test]
    fn webkit_observer_that_was_never_registered_no_longer_throws() {
        // Loads WebKit so its observer class exists, as it does in the app.
        let _ = objc2_web_kit::WKWebView::class();
        let webkit = observer(c"WKWindowVisibilityObserver");
        assert_eq!(webkit.class().name(), c"WKWindowVisibilityObserver");
        let window = window();
        let plain = observer(c"NSObject");

        assert!(
            !remove(window, plain),
            "AppKit throws for an unregistered observer"
        );
        assert!(
            !remove(window, webkit),
            "the same holds for WebKit's before the guard"
        );

        super::install();
        super::install();

        assert!(
            remove(window, webkit),
            "the guard swallows it for WebKit's observer"
        );
        assert!(
            !remove(window, plain),
            "and leaves every other observer alone"
        );
    }
}
