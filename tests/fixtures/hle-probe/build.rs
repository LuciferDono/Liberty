fn main() {
    println!("cargo:rustc-link-arg-cdylib=/DELAYLOAD:liberty-probe-delayed.dll");
    println!("cargo:rustc-link-lib=delayimp");
}
