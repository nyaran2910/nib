//! The portable v1 vault configuration. This contains storage credentials, not an MCP login key.
//! Keep decoding errors independent of the input so secrets never appear in error messages.
use base64::{engine::general_purpose::{URL_SAFE, URL_SAFE_NO_PAD}, Engine};
use serde::{Deserialize, Serialize};

const PREFIX: &str = "nib-vault:";
pub const INVALID: &str = "Invalid or incomplete setup code. Copy it again.";
pub const MCP_KEY: &str = "This is an MCP connection key. Use Copy Setup Code instead.";

#[derive(Clone, Serialize, Deserialize)]
pub struct VaultSetupCode {
    pub v: u32,
    pub mode: String,
    pub name: Option<String>,
    pub github_repo: Option<String>,
    pub github_branch: Option<String>,
    pub r2_account_id: Option<String>,
    pub r2_endpoint: Option<String>,
    pub r2_bucket: Option<String>,
    pub r2_prefix: Option<String>,
    pub history_mode: Option<String>,
    pub history_repo: Option<String>,
    pub history_branch: Option<String>,
    pub history_every_hours: Option<u32>,
    pub r2_access_key_id: Option<String>,
    pub r2_secret_access_key: Option<String>,
    pub github_token: Option<String>,
}

fn present(s: &Option<String>) -> bool {
    s.as_deref().is_some_and(|s| !s.trim().is_empty())
}

impl VaultSetupCode {
    fn validate(&self) -> Result<(), String> {
        if self.v != 1 {
            return Err("Unsupported setup code version. Update Nib.".into());
        }
        match self.mode.as_str() {
            "r2" => {
                if !(present(&self.r2_account_id) || present(&self.r2_endpoint))
                    || !present(&self.r2_bucket)
                    || !present(&self.r2_access_key_id)
                    || !present(&self.r2_secret_access_key)
                {
                    return Err("Setup code is missing R2 settings or keys.".into());
                }
                match self.history_mode.as_deref() {
                    Some("manual" | "periodic") => {
                        if !present(&self.history_repo) || !present(&self.github_token) {
                            return Err("Setup code is missing the GitHub history repository or token.".into());
                        }
                    }
                    None | Some("off") => {}
                    _ => return Err(INVALID.into()),
                }
                if self.history_every_hours == Some(0) {
                    return Err(INVALID.into());
                }
            }
            "github" => {
                if !present(&self.github_repo) {
                    return Err("Setup code is missing the GitHub repository.".into());
                }
            }
            _ => return Err(INVALID.into()),
        }
        Ok(())
    }

    pub fn encode(&self) -> Result<String, String> {
        self.validate()?;
        let bytes = serde_json::to_vec(self).map_err(|_| INVALID)?;
        Ok(format!("{PREFIX}{}", URL_SAFE_NO_PAD.encode(bytes)))
    }

    pub fn decode(text: &str) -> Result<Self, String> {
        let trimmed = text.trim();
        // An OAuth owner key is 32 random bytes in unpadded base64url. Never consume it as a vault code.
        let Some(body) = trimmed.strip_prefix(PREFIX) else {
            if trimmed.len() == 43
                && URL_SAFE_NO_PAD.decode(trimmed).is_ok_and(|v| v.len() == 32)
            {
                return Err(MCP_KEY.into());
            }
            return Err(INVALID.into());
        };
        // Wrapped text and ordinary base64url padding are harmless, but do not guess a missing
        // prefix, truncate a secret, or strip arbitrary punctuation.
        let compact: String = body.chars().filter(|c| !c.is_whitespace()).collect();
        if compact.is_empty() || compact.len() > 64 * 1024 {
            return Err(INVALID.into());
        }
        let bytes = URL_SAFE_NO_PAD.decode(&compact)
            .or_else(|_| URL_SAFE.decode(&compact))
            .map_err(|_| INVALID)?;
        let code: Self = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
        code.validate()?;
        Ok(code)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> VaultSetupCode {
        VaultSetupCode {
            v: 1,
            mode: "r2".into(),
            name: Some("ノート 📖".into()),
            github_repo: None,
            github_branch: Some("main".into()),
            r2_account_id: Some("0123456789abcdef0123456789abcdef".into()),
            r2_endpoint: None,
            r2_bucket: Some("test-bucket".into()),
            r2_prefix: Some("nested/vault".into()),
            history_mode: Some("periodic".into()),
            history_repo: Some("example/notes".into()),
            history_branch: Some("main".into()),
            history_every_hours: Some(7),
            r2_access_key_id: Some("FAKE_TEST_ACCESS".into()),
            r2_secret_access_key: Some("FAKE_TEST_SECRET".into()),
            github_token: Some("FAKE_TEST_TOKEN".into()),
        }
    }

    #[test]
    fn portable_code_round_trip_accepts_existing_version_1_and_unicode() {
        let code = sample();
        let encoded = code.encode().unwrap();
        let decoded = VaultSetupCode::decode(&encoded).unwrap();
        assert_eq!(decoded.name, code.name);
        assert_eq!(decoded.mode, "r2");
        assert_eq!(decoded.r2_prefix, code.r2_prefix);
        assert_eq!(decoded.history_every_hours, Some(7));
        assert_eq!(decoded.r2_access_key_id, code.r2_access_key_id);
        assert_eq!(decoded.r2_secret_access_key, code.r2_secret_access_key);
        assert_eq!(decoded.github_token, code.github_token);
        // The v1 wire format remains compatible with existing Nib installations.
        let json = URL_SAFE_NO_PAD.decode(encoded.strip_prefix(PREFIX).unwrap()).unwrap();
        let value: serde_json::Value = serde_json::from_slice(&json).unwrap();
        assert_eq!(value["v"], 1);
        assert!(value.get("vault_path").is_none());
    }

    #[test]
    fn pasted_line_wraps_and_padding_survive_but_truncation_never_does() {
        let body = URL_SAFE.encode(serde_json::to_vec(&sample()).unwrap());
        let wrapped = body.as_bytes().chunks(37)
            .map(|c| std::str::from_utf8(c).unwrap()).collect::<Vec<_>>().join("\r\n");
        assert!(VaultSetupCode::decode(&format!("  {PREFIX}{wrapped}\n")).is_ok());
        let encoded = sample().encode().unwrap();
        assert!(VaultSetupCode::decode(&encoded[..encoded.len() - 4]).is_err());
        assert!(VaultSetupCode::decode(encoded.strip_prefix(PREFIX).unwrap()).is_err());
        assert!(VaultSetupCode::decode("nib-vault:bnVsbA").is_err()); // JSON null
    }

    #[test]
    fn rejects_wrong_credential_and_incomplete_or_unsupported_payloads() {
        let owner = URL_SAFE_NO_PAD.encode([0x42; 32]);
        assert_eq!(VaultSetupCode::decode(&owner).err().as_deref(), Some(MCP_KEY));
        let mut code = sample();
        code.r2_secret_access_key = None;
        assert!(code.encode().is_err());
        let body = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&code).unwrap());
        assert!(VaultSetupCode::decode(&format!("{PREFIX}{body}")).is_err());
        let mut code = sample();
        code.v = 2;
        let body = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&code).unwrap());
        assert_eq!(
            VaultSetupCode::decode(&format!("{PREFIX}{body}")).err().as_deref(),
            Some("Unsupported setup code version. Update Nib.")
        );
    }

    #[test]
    fn github_code_does_not_require_token_for_git_authenticated_destinations() {
        let mut code = sample();
        code.mode = "github".into();
        code.github_repo = Some("example/notes".into());
        code.github_token = None;
        let enc = code.encode().unwrap();
        assert_eq!(VaultSetupCode::decode(&enc).unwrap().github_repo, code.github_repo);
    }
}
