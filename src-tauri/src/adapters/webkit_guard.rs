//! Keeps a WebKit bookkeeping slip from killing the app.
//!
//! A WKWebView watches its window through a `WKWindowVisibilityObserver`, registered with key-value
//! observing on the `NSWindow`. When the view leaves the window (the window closes, a browser tab
//! closes or moves to another window), WebKit removes those observations. On recent macOS it can try
//! to remove one it never registered, or one already gone, after the app has run for hours (sleep and
//! wake, display changes). `NSWindow` then throws "cannot remove an observer ... because it is not
//! registered", nothing in wry or tauri catches it, and the process aborts (crash on quit, 0.44.0).
//!
//! The guard wraps `-[NSWindow removeObserver:forKeyPath:context:]`: for WebKit's visibility observer
//! only, an exception is caught and logged, since an observation that is not there has nothing left
//! to remove. Every other caller goes straight to the original method.

#[cfg(target_os = "macos")]
pub fn install() {
    macos::install();
}

#[cfg(not(target_os = "macos"))]
pub fn install() {}

#[cfg(target_os = "macos")]
mod macos {
    use std::ffi::{CStr, c_void};
    use std::panic::AssertUnwindSafe;
    use std::sync::OnceLock;

    use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
    use objc2::{ffi, sel};

    type RemoveObserver = unsafe extern "C-unwind" fn(
        *mut AnyObject,
        Sel,
        *mut AnyObject,
        *mut AnyObject,
        *mut c_void,
    );

    static ORIGINAL: OnceLock<RemoveObserver> = OnceLock::new();

    const GUARDED_OBSERVER: &CStr = c"WKWindowVisibilityObserver";

    pub fn install() {
        if ORIGINAL.get().is_some() {
            return;
        }
        let Some(window) = AnyClass::get(c"NSWindow") else {
            return;
        };
        let selector = sel!(removeObserver:forKeyPath:context:);
        let Some(method) = window.instance_method(selector) else {
            return;
        };
        // SAFETY: the method is `-removeObserver:forKeyPath:context:`, whose implementation has the
        // signature of `RemoveObserver`; NSWindow inherits or defines it.
        let original: RemoveObserver = unsafe { std::mem::transmute(method.implementation()) };
        if ORIGINAL.set(original).is_err() {
            return;
        }
        let replacement: RemoveObserver = guarded;
        // SAFETY: `replacement` has the same signature and type encoding as the method it replaces,
        // and `ORIGINAL` holds the previous implementation before the swap, so a call that arrives
        // during the swap still finds it. class_replaceMethod adds an override on NSWindow when the
        // method is only inherited, so NSObject itself is never touched.
        unsafe {
            let types = ffi::method_getTypeEncoding(method);
            ffi::class_replaceMethod(
                window as *const AnyClass as *mut AnyClass,
                selector,
                std::mem::transmute::<RemoveObserver, Imp>(replacement),
                types,
            );
        }
    }

    unsafe extern "C-unwind" fn guarded(
        this: *mut AnyObject,
        cmd: Sel,
        observer: *mut AnyObject,
        key_path: *mut AnyObject,
        context: *mut c_void,
    ) {
        let Some(original) = ORIGINAL.get().copied() else {
            return;
        };
        if !is_webkit_visibility_observer(observer) {
            // SAFETY: the original implementation, called with the arguments it was given.
            unsafe { original(this, cmd, observer, key_path, context) };
            return;
        }
        // SAFETY: as above; the exception, if any, is caught on this side of the boundary.
        let outcome = objc2::exception::catch(AssertUnwindSafe(|| unsafe {
            original(this, cmd, observer, key_path, context)
        }));
        if let Err(exception) = outcome {
            let reason = exception
                .as_deref()
                .map(|exception| format!("{exception:?}"))
                .unwrap_or_else(|| "unknown exception".to_string());
            eprintln!(
                "ataraxia: ignored a WebKit window observer that was not registered: {reason}"
            );
        }
    }

    fn is_webkit_visibility_observer(observer: *mut AnyObject) -> bool {
        // SAFETY: AppKit hands over a live object or nil.
        let Some(observer) = (unsafe { observer.as_ref() }) else {
            return false;
        };
        observer.class().name() == GUARDED_OBSERVER
    }
}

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
