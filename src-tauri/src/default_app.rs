//! macOS: making Nib the app that opens Markdown files (Finder double-click, `open note.md`).

use std::ffi::{c_char, c_void, CString};

type CFStringRef = *const c_void;
type CFAllocatorRef = *const c_void;
const UTF8: u32 = 0x0800_0100;
const ROLES_ALL: u32 = 0xFFFF_FFFF;

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFStringCreateWithCString(alloc: CFAllocatorRef, c_str: *const c_char, encoding: u32) -> CFStringRef;
    fn CFStringGetCString(s: CFStringRef, buffer: *mut c_char, size: isize, encoding: u32) -> bool;
    fn CFRelease(cf: *const c_void);
}

#[link(name = "CoreServices", kind = "framework")]
extern "C" {
    fn LSSetDefaultRoleHandlerForContentType(content_type: CFStringRef, role: u32, bundle_id: CFStringRef) -> i32;
    fn LSCopyDefaultRoleHandlerForContentType(content_type: CFStringRef, role: u32) -> CFStringRef;
}

const BUNDLE_ID: &str = "dev.nib.notes";
const MARKDOWN_TYPES: &[&str] = &["net.daringfireball.markdown", "public.markdown"];

struct CfString(CFStringRef);

impl CfString {
    fn new(s: &str) -> Option<Self> {
        let c = CString::new(s).ok()?;
        // SAFETY: a valid NUL-terminated UTF-8 string; the result is released in Drop
        let r = unsafe { CFStringCreateWithCString(std::ptr::null(), c.as_ptr(), UTF8) };
        (!r.is_null()).then_some(Self(r))
    }
}

impl Drop for CfString {
    fn drop(&mut self) {
        // SAFETY: created by a CF "Create" function, so owned here
        unsafe { CFRelease(self.0) }
    }
}

/// The bundle ID of the app that opens Markdown now.
pub fn current_handler() -> Option<String> {
    let ty = CfString::new(MARKDOWN_TYPES[0])?;
    // SAFETY: `ty` is a valid CFString; the result follows the Copy rule and is released below
    let handler = unsafe { LSCopyDefaultRoleHandlerForContentType(ty.0, ROLES_ALL) };
    if handler.is_null() {
        return None;
    }
    let owned = CfString(handler);
    let mut buf = vec![0 as c_char; 512];
    // SAFETY: the buffer is as large as stated
    let ok = unsafe { CFStringGetCString(owned.0, buf.as_mut_ptr(), buf.len() as isize, UTF8) };
    if !ok {
        return None;
    }
    // SAFETY: CFStringGetCString wrote a NUL-terminated string
    let s = unsafe { std::ffi::CStr::from_ptr(buf.as_ptr()) };
    Some(s.to_string_lossy().to_string())
}

pub fn is_default() -> bool {
    current_handler().is_some_and(|h| h.eq_ignore_ascii_case(BUNDLE_ID))
}

pub fn make_default() -> Result<(), String> {
    let bundle = CfString::new(BUNDLE_ID).ok_or("bundle id")?;
    let mut last = 0;
    for ty in MARKDOWN_TYPES {
        let t = CfString::new(ty).ok_or("type")?;
        // SAFETY: both arguments are valid CFStrings
        let status = unsafe { LSSetDefaultRoleHandlerForContentType(t.0, ROLES_ALL, bundle.0) };
        if status != 0 {
            last = status;
        }
    }
    if is_default() {
        Ok(())
    } else {
        Err(format!("macOS did not accept the change (status {last}). Use Finder: Get Info → Open with → Nib → Change All."))
    }
}

pub fn markdown_default_app() -> (bool, Option<String>) {
    (is_default(), current_handler())
}

pub fn make_nib_default_for_markdown() -> Result<(), String> {
    make_default()
}
