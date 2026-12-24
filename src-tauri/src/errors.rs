//! 给用户看的报错不写死中文，返回错误码 `ERR:<代码>:<参数>`，由前端按界面语言翻译
//! （`src/lib/backend-error.ts`，词条 `backendErr.<代码>`，参数依次替换 `{0}` `{1}`）。
//! 新错误码要在 `src/lib/i18n/{zh,en}/common.ts` 加词条，`backend-error-coverage.test.ts` 会扫描源码检查。

pub(crate) const ERR_CODE_PREFIX: &str = "ERR:";

/// 生成错误码：`err_code!("read_failed", "usage", code)` → `ERR:read_failed:usage:1`。
/// 参数只能是数字或由字母、数字、`_` `.` `-` 组成的名字（前端有 `backendErr.res.<名字>` 词条的会再翻译，
/// 如 usage → 用量）。stderr、解析错误这类任意文字用 `err_detail` 作为详情拼在后面，原样显示。
macro_rules! err_code {
    ($code:literal $(, $arg:expr)* $(,)?) => {{
        #[allow(unused_mut)]
        let mut s = format!("{}{}", $crate::errors::ERR_CODE_PREFIX, $code);
        $( s.push(':'); s.push_str(&$arg.to_string()); )*
        s
    }};
}

/// 带详情的错误码：`ERR:<代码>...: <详情>`
pub(crate) fn err_detail(code: String, detail: impl std::fmt::Display) -> String {
    format!("{}: {}", code, detail)
}
