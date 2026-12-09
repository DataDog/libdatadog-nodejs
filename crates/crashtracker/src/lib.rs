use napi::{Env, Unknown};
use napi_derive::napi;

mod unhandled_exception;

#[cfg(unix)]
mod wasm_trap_filter {
    use libdd_crashtracker::SignalFilterAction;
    use std::ffi::{c_int, c_void};
    use std::sync::OnceLock;

    /// `bool v8::TryHandleWebAssemblyTrapPosix(int, siginfo_t*, void*)`, exported by Node.js.
    type TryHandleWasmTrapFn =
        unsafe extern "C" fn(c_int, *mut libc::siginfo_t, *mut c_void) -> bool;

    #[cfg(target_os = "linux")]
    const SYMBOL: &[u8] = b"_ZN2v829TryHandleWebAssemblyTrapPosixEiP9siginfo_tPv\0";
    #[cfg(target_os = "macos")]
    const SYMBOL: &[u8] = b"_ZN2v829TryHandleWebAssemblyTrapPosixEiP9__siginfoPv\0";

    /// The only signal V8's trap handler recovers (`kOobSignal` in V8's
    /// `src/trap-handler/handler-inside-posix.h`, same on x64 and arm64).
    #[cfg(target_os = "linux")]
    const OOB_SIGNAL: c_int = libc::SIGSEGV;
    #[cfg(target_os = "macos")]
    const OOB_SIGNAL: c_int = libc::SIGBUS;

    /// Same test as V8's `IsKernelGeneratedSignal`: `si_code > 0`, and not one of the codes of
    /// signals sent by a process (SI_USER, SI_QUEUE, SI_TIMER, SI_ASYNCIO, SI_MESGQ). These codes
    /// are <= 0 on Linux, and 0x10001 to 0x10005 on macOS (`<sys/signal.h>`, not in `libc`).
    ///
    /// Best-effort on macOS: XNU's `sendsig` fills the siginfo of every SIGBUS the same way
    /// (`si_code` BUS_ADRALN on arm64, BUS_ADRERR on x64, `si_addr` of the thread's last fault,
    /// no `si_pid`), so a SIGBUS sent by `kill` passes this test. Node's own handler, which
    /// crashtracker chains to, calls V8 for every SIGBUS on macOS anyway.
    fn is_kernel_generated(sig_info: *const libc::siginfo_t) -> bool {
        if sig_info.is_null() {
            return false;
        }
        // SAFETY: non-null `siginfo_t` given by the kernel to the signal handler.
        let code = unsafe { (*sig_info).si_code };
        let sent_by_process = cfg!(target_os = "macos") && (0x10001..=0x10005).contains(&code);
        code > 0 && !sent_by_process
    }

    static TRY_HANDLE_WASM_TRAP: OnceLock<Option<TryHandleWasmTrapFn>> = OnceLock::new();

    fn resolve() -> Option<TryHandleWasmTrapFn> {
        // SAFETY: dlsym with RTLD_DEFAULT and a NUL-terminated name. A non-null result is V8's
        // exported function, which has the signature above.
        let ptr = unsafe { libc::dlsym(libc::RTLD_DEFAULT, SYMBOL.as_ptr().cast()) };
        if ptr.is_null() {
            None
        } else {
            Some(unsafe { std::mem::transmute::<*mut c_void, TryHandleWasmTrapFn>(ptr) })
        }
    }

    /// Lets V8 recover WebAssembly out-of-bounds traps before crashtracker reports a crash.
    unsafe extern "C" fn filter(
        signum: i32,
        sig_info: *mut libc::siginfo_t,
        ucontext: *mut c_void,
    ) -> SignalFilterAction {
        // V8 clears its "thread in Wasm" flag before checking the signal: only call it for a
        // signal it can recover, or a later Wasm trap on this thread would become fatal.
        if signum != OOB_SIGNAL || !is_kernel_generated(sig_info) {
            return SignalFilterAction::ReportCrash;
        }
        // `register` resolves the symbol before the handler is installed, so `get` only reads.
        if let Some(Some(f)) = TRY_HANDLE_WASM_TRAP.get() {
            if f(signum, sig_info, ucontext) {
                return SignalFilterAction::HandledReturnImmediately;
            }
        }
        SignalFilterAction::ReportCrash
    }

    pub fn register() {
        TRY_HANDLE_WASM_TRAP.get_or_init(resolve);
        // Only fails for a null callback, which `filter` is not.
        let _ = libdd_crashtracker::register_signal_filter_callback(filter);
    }
}

/// Ensures that if signals is empty, default signals are applied.
/// This is necessary because NAPI deserialization bypasses the
/// CrashtrackerConfiguration::new() constructor where the default
/// signals logic exists.
fn apply_default_signals(
    config: libdd_crashtracker::CrashtrackerConfiguration,
) -> libdd_crashtracker::CrashtrackerConfiguration {
    if config.signals().is_empty() {
        let mut value = serde_json::to_value(&config).unwrap();
        value["signals"] = serde_json::to_value(libdd_crashtracker::default_signals()).unwrap();
        serde_json::from_value(value).unwrap()
    } else {
        config
    }
}

#[napi]
pub fn init(
    env: Env,
    config: Unknown,
    receiver_config: Unknown,
    metadata: Unknown,
) -> napi::Result<()> {
    let config: libdd_crashtracker::CrashtrackerConfiguration = env.from_js_value(config)?;
    let receiver_config = env.from_js_value(receiver_config)?;
    let metadata = env.from_js_value(metadata)?;

    let config = apply_default_signals(config);

    #[cfg(unix)]
    wasm_trap_filter::register();

    libdd_crashtracker::init(config, receiver_config, metadata).unwrap();

    Ok(())
}

#[napi]
pub fn update_config(env: Env, config: Unknown) -> napi::Result<()> {
    let config: libdd_crashtracker::CrashtrackerConfiguration = env.from_js_value(config)?;

    let config = apply_default_signals(config);

    libdd_crashtracker::update_config(config).unwrap();

    Ok(())
}

#[napi]
pub fn update_metadata(env: Env, metadata: Unknown) -> napi::Result<()> {
    let metadata = env.from_js_value(metadata)?;

    libdd_crashtracker::update_metadata(metadata).unwrap();

    Ok(())
}

#[napi]
pub fn begin_profiler_serializing(_env: Env) -> napi::Result<()> {
    let _ = libdd_crashtracker::begin_op(libdd_crashtracker::OpTypes::ProfilerSerializing);

    Ok(())
}

#[napi]
pub fn end_profiler_serializing(_env: Env) -> napi::Result<()> {
    let _ = libdd_crashtracker::end_op(libdd_crashtracker::OpTypes::ProfilerSerializing);

    Ok(())
}
