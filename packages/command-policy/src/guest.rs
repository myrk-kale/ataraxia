use super::{Policy, inspect};
use std::cell::RefCell;

#[link(wasm_import_module = "parallax")]
unsafe extern "C" {
    fn config_len() -> usize;
    fn config_read(ptr: *mut u8);
}

thread_local! {
    static BUFFER: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static POLICY: Policy = {
        // The host copies exactly config_len bytes into guest linear memory.
        let mut data=vec![0;unsafe { config_len() }];
        unsafe { config_read(data.as_mut_ptr()) };
        let lines:Vec<String>=serde_json::from_slice(&data).unwrap();
        Policy::compile(&lines).unwrap()
    };
}

#[unsafe(no_mangle)]
pub extern "C" fn contract_version() -> i32 {
    1
}

#[unsafe(no_mangle)]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    BUFFER.with_borrow_mut(|b| {
        b.resize(len, 0);
        b.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn on_message(ptr: *mut u8, len: usize) -> u64 {
    BUFFER.with_borrow_mut(|b| {
        assert_eq!((b.as_mut_ptr(), b.len()), (ptr, len));
        let input = serde_json::from_slice(b).unwrap();
        let result = POLICY.with(|p| inspect(p, &input));
        b.clear();
        serde_json::to_writer(&mut *b, &result).unwrap();
        ((b.as_ptr() as u64) << 32) | b.len() as u64
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn on_response_body(ptr: *mut u8, len: usize) -> u64 {
    on_message(ptr, len)
}

#[unsafe(no_mangle)]
pub extern "C" fn on_stream_end(ptr: *mut u8, len: usize) -> u64 {
    on_message(ptr, len)
}
