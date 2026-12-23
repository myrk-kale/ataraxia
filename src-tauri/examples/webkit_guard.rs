//! Run on macOS with `cargo run --release --example webkit_guard`.
//! Cargo's test harness uses unwind even in release and missed the abort in 0.54.1.

#[cfg(target_os = "macos")]
fn main() {
    use objc2::runtime::{AnyClass, AnyObject};
    use objc2::{ClassType, msg_send};
    use objc2_foundation::NSString;

    assert!(cfg!(panic = "abort"), "run with --release");
    let _ = objc2_web_kit::WKWebView::class();
    let window = AnyClass::get(c"NSWindow").expect("AppKit is linked");
    let observer = AnyClass::get(c"WKWindowVisibilityObserver").expect("WebKit observer");
    let key = NSString::from_str("contentLayoutRect");
    let context = std::ptr::null_mut::<std::ffi::c_void>();
    ataraxia_lib::adapters::webkit_guard::install();

    // Only exercise KVO, without opening a window or initializing a WebKit page.
    unsafe {
        let window: *mut AnyObject = msg_send![window, alloc];
        let observer: *mut AnyObject = msg_send![observer, alloc];
        let _: () = msg_send![window, addObserver: observer, forKeyPath: &*key, options: 0usize, context: context];
        for _ in 0..2 {
            let _: () =
                msg_send![window, removeObserver: observer, forKeyPath: &*key, context: context];
        }
    }
}

#[cfg(not(target_os = "macos"))]
fn main() {}
