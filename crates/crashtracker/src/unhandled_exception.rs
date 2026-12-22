use libdd_crashtracker::{StackFrame, StackTrace};
use napi::bindgen_prelude::{FnArgs, Function, JsObjectValue, Object};
use napi::{Env, JsValue, Unknown};
use napi_derive::napi;

fn exception_type<'a>(name: Option<&'a str>, origin: &str) -> &'a str {
    match name {
        Some(
            known @ ("Error"
            | "TypeError"
            | "RangeError"
            | "ReferenceError"
            | "SyntaxError"
            | "EvalError"
            | "URIError"
            | "AggregateError"
            | "SuppressedError"
            | "CompileError"
            | "LinkError"
            | "RuntimeError"
            | "UnhandledPromiseRejection"),
        ) => known,
        _ if origin == "unhandledRejection" => "unhandledRejection",
        _ => "uncaughtException",
    }
}

fn error_details(env: &Env, error: Unknown) -> napi::Result<(Option<String>, Vec<StackFrame>)> {
    // Node-API recognizes errors from other realms, but not proxies around errors.
    let native = error.is_error()?;
    let extract: Function<FnArgs<(Unknown, bool)>, Object> =
        env.run_script(include_str!("error-details.js"))?;
    let details = extract.call((error, native).into())?;
    let name = details.get_named_property::<String>("name").ok();
    let frames = details.get_named_property::<Unknown>("frames")?;
    Ok((name, env.from_js_value(frames).unwrap_or_default()))
}

fn report_unhandled(env: &Env, error: Unknown, origin: &str) -> napi::Result<()> {
    let (name, frames) = error_details(env, error).unwrap_or_default();
    let kind = exception_type(name.as_deref(), origin);
    // Node's wrapper for a rejected non-Error has no application throw site.
    let wrapped_rejection = origin == "unhandledRejection" && kind == "UnhandledPromiseRejection";
    let stacktrace = if frames.is_empty() || wrapped_rejection {
        StackTrace::new_incomplete()
    } else {
        StackTrace::from_frames(frames, false)
    };

    libdd_crashtracker::report_unhandled_exception(Some(kind), None, stacktrace).unwrap();
    Ok(())
}

#[napi]
pub fn report_uncaught_exception_monitor(
    env: Env,
    error: Unknown,
    origin: String,
) -> napi::Result<()> {
    report_unhandled(&env, error, &origin)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn known_types_are_preserved() {
        for name in [
            "TypeError",
            "Error",
            "AggregateError",
            "UnhandledPromiseRejection",
        ] {
            assert_eq!(exception_type(Some(name), "unhandledRejection"), name);
        }
    }

    #[test]
    fn unknown_names_and_origins_use_fixed_fallbacks() {
        for name in [
            None,
            Some(""),
            Some("TypeError\nsynthetic"),
            Some("CustomError"),
        ] {
            assert_eq!(
                exception_type(name, "uncaughtException"),
                "uncaughtException"
            );
            assert_eq!(
                exception_type(name, "unhandledRejection"),
                "unhandledRejection"
            );
            assert_eq!(exception_type(name, "synthetic"), "uncaughtException");
        }
    }
}
