#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // With arguments the executable is the `nib` command line; without, the app
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    if let Some(code) = nib_lib::cli::maybe_run() {
        std::process::exit(code);
    }
    nib_lib::run()
}
