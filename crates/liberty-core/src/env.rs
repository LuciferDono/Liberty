//! Environment switches: thin wrappers over `std::env`.

use std::env::VarError;
use std::ffi::OsString;

/// `std::env::var`.
pub fn var(name: &str) -> Result<String, VarError> {
    std::env::var(name)
}

/// `std::env::var_os`.
pub fn var_os(name: &str) -> Option<OsString> {
    std::env::var_os(name)
}

/// The variable's value when it is set (the name `env(name)` of the spec).
pub fn env(name: &str) -> Option<String> {
    var(name).ok()
}
