use crate::core::config::{local_state_dir, StorageConfig, StorageCredentials};
use async_trait::async_trait;
use chrono::Utc;
use hmac::{Hmac, Mac};
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, AUTHORIZATION, CONTENT_TYPE};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::time::Duration;
use thiserror::Error;

type HmacSha256 = Hmac<Sha256>;

#[derive(Debug, Error)]
pub enum StorageError {
    #[error("Storage provider not configured: {0}")]
    NotConfigured(String),
    #[error("Upload failed: {0}")]
    UploadFailed(String),
    #[error("Connection failed: {0}")]
    ConnectionFailed(String),
    #[error("Delete failed: {0}")]
    DeleteFailed(String),
    #[error("IO error: {0}")]
    Io(#[from] std::io::Error),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UploadedAsset {
    /// Stable key used for reference counting and soft-delete tracking
    pub key: String,
    /// Public or local URL embedded into Markdown (`![alt](url)`)
    pub url: String,
    pub mime_type: String,
    pub bytes: usize,
    pub synced: bool,
}

/// Abstraction over image/asset storage backends so local note folders stay clean.
/// Supports optional WebP conversion (configured via `auto_convert_webp`) and Cloudflare R2 / S3 upload.
#[allow(dead_code)]
#[async_trait]
pub trait StorageProvider: Send + Sync {
    async fn upload_asset(
        &self,
        filename_hint: &str,
        mime_type: &str,
        bytes: Vec<u8>,
    ) -> Result<UploadedAsset, StorageError>;

    async fn soft_delete(&self, key: &str) -> Result<(), StorageError>;

    async fn restore(&self, key: &str) -> Result<(), StorageError>;

    async fn purge_expired(&self) -> Result<usize, StorageError>;
}

/// Offline-first local cache provider stored under `~/.local/state/nib/media-cache/`.
pub struct LocalCacheStorageProvider;

#[async_trait]
impl StorageProvider for LocalCacheStorageProvider {
    async fn upload_asset(
        &self,
        filename_hint: &str,
        mime_type: &str,
        bytes: Vec<u8>,
    ) -> Result<UploadedAsset, StorageError> {
        let cache_dir = local_state_dir().join("media-cache");
        fs::create_dir_all(&cache_dir)?;

        let ext = extension_from_mime(mime_type);
        let safe_stem: String = filename_hint
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .take(32)
            .collect();
        let stem = if safe_stem.is_empty() {
            "image"
        } else {
            &safe_stem
        };
        let key = format!("{}-{stem}.{ext}", uuid::Uuid::new_v4().simple());
        let file_path = cache_dir.join(&key);
        fs::write(&file_path, &bytes)?;

        Ok(UploadedAsset {
            url: file_path.to_string_lossy().to_string(),
            key,
            mime_type: mime_type.to_string(),
            bytes: bytes.len(),
            synced: false,
        })
    }

    async fn soft_delete(&self, _key: &str) -> Result<(), StorageError> {
        Ok(())
    }

    async fn restore(&self, _key: &str) -> Result<(), StorageError> {
        Ok(())
    }

    async fn purge_expired(&self) -> Result<usize, StorageError> {
        Ok(0)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct R2ObjectEntry {
    pub key: String,
    pub etag: String,
    pub size: u64,
    /// ISO 8601 time of the last write, as R2 reports it
    pub last_modified: String,
}

/// What a conditional `GET` found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConditionalObject {
    NotModified,
    Missing,
    Found { bytes: Vec<u8>, etag: String },
}

/// The parts of an R2 S3 API address such as `https://<account>.r2.cloudflarestorage.com/<bucket>`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct R2Address {
    pub account_id: Option<String>,
    /// Kept only for endpoints the account ID cannot rebuild (jurisdictions such as `eu`)
    pub endpoint: Option<String>,
    pub bucket: Option<String>,
}

/// Reads an R2 S3 API URL (or a bare account ID). `None` when it is neither.
pub fn parse_r2_address(input: &str) -> Option<R2Address> {
    let raw = input.trim();
    if raw.is_empty() {
        return None;
    }
    let is_hex_id = |s: &str| s.len() == 32 && s.chars().all(|c| c.is_ascii_hexdigit());
    if is_hex_id(raw) {
        return Some(R2Address { account_id: Some(raw.to_ascii_lowercase()), ..Default::default() });
    }
    let without_scheme = raw
        .strip_prefix("https://")
        .or_else(|| raw.strip_prefix("http://"))
        .unwrap_or(raw);
    let (host, path) = match without_scheme.find('/') {
        Some(i) => (&without_scheme[..i], &without_scheme[i + 1..]),
        None => (without_scheme, ""),
    };
    let host = host.to_ascii_lowercase();
    let rest = host.strip_suffix(".r2.cloudflarestorage.com")?;
    let mut parts = rest.split('.');
    let account = parts.next().filter(|a| !a.is_empty())?.to_string();
    let jurisdiction = parts.next();
    let bucket = path.split(['/', '?', '#']).next().filter(|b| !b.is_empty()).map(str::to_string);
    Some(R2Address {
        account_id: Some(account),
        endpoint: jurisdiction.map(|_| format!("https://{host}")),
        bucket,
    })
}

/// Cloudflare R2 / S3-compatible provider using AWS Signature Version 4 (`auto` region).
/// Credentials are entered by the user in Settings and stored locally in `~/.local/state/nib/credentials.json`.
#[derive(Clone)]
pub struct R2StorageProvider {
    pub endpoint: String,
    pub bucket: String,
    pub public_base_url: Option<String>,
    pub access_key_id: String,
    pub secret_access_key: String,
}

impl R2StorageProvider {
    pub fn from_config(
        cfg: &StorageConfig,
        creds: &StorageCredentials,
    ) -> Result<Self, StorageError> {
        Self::from_vault_params(
            cfg.r2_account_id.as_deref(),
            cfg.r2_endpoint.as_deref(),
            cfg.r2_bucket.as_deref(),
            cfg.r2_public_base_url.as_deref(),
            creds,
        )
    }

    pub fn from_vault_params(
        account_id: Option<&str>,
        endpoint: Option<&str>,
        bucket: Option<&str>,
        public_base_url: Option<&str>,
        creds: &StorageCredentials,
    ) -> Result<Self, StorageError> {
        let bucket = bucket
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .ok_or_else(|| StorageError::NotConfigured("Cloudflare R2 bucket is missing".into()))?;

        let endpoint = endpoint
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| {
                account_id
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|id| format!("https://{id}.r2.cloudflarestorage.com"))
            })
            .ok_or_else(|| {
                StorageError::NotConfigured("Cloudflare R2 Account ID or Endpoint is missing".into())
            })?;

        let access_key_id = creds
            .r2_access_key_id
            .clone()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| {
                StorageError::NotConfigured("Cloudflare R2 Access Key ID is missing".into())
            })?;

        let secret_access_key = creds
            .r2_secret_access_key
            .clone()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| {
                StorageError::NotConfigured("Cloudflare R2 Secret Access Key is missing".into())
            })?;

        Ok(Self {
            endpoint: endpoint.trim_end_matches('/').to_string(),
            bucket,
            public_base_url: public_base_url
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.trim_end_matches('/').to_string()),
            access_key_id: access_key_id.trim().to_string(),
            secret_access_key: secret_access_key.trim().to_string(),
        })
    }

    fn http_client() -> Result<reqwest::Client, StorageError> {
        reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .read_timeout(Duration::from_secs(45))
            .build()
            .map_err(|e| StorageError::ConnectionFailed(e.to_string()))
    }

    fn host(&self) -> &str {
        self.endpoint
            .trim_start_matches("https://")
            .trim_start_matches("http://")
            .split('/')
            .next()
            .unwrap_or("")
    }

    fn signed_headers_with_query(
        &self,
        method: &str,
        canonical_uri: &str,
        query: &[(&str, &str)],
        content_type: Option<&str>,
        payload: &[u8],
    ) -> Result<(HeaderMap, String), StorageError> {
        let now = Utc::now();
        let amz_date = now.format("%Y%m%dT%H%M%SZ").to_string();
        let date_stamp = now.format("%Y%m%d").to_string();
        let region = "auto";
        let service = "s3";
        let host = self.host();
        let payload_hash = hex::encode(Sha256::digest(payload));

        let mut encoded_query: Vec<(String, String)> = query
            .iter()
            .map(|(k, v)| (aws_uri_encode(k, true), aws_uri_encode(v, true)))
            .collect();
        encoded_query.sort();
        let canonical_query = encoded_query
            .into_iter()
            .map(|(k, v)| format!("{k}={v}"))
            .collect::<Vec<_>>()
            .join("&");

        let (canonical_headers, signed_headers) = match content_type {
            Some(ct) => (
                format!(
                    "content-type:{ct}\nhost:{host}\nx-amz-content-sha256:{payload_hash}\nx-amz-date:{amz_date}\n"
                ),
                "content-type;host;x-amz-content-sha256;x-amz-date",
            ),
            None => (
                format!(
                    "host:{host}\nx-amz-content-sha256:{payload_hash}\nx-amz-date:{amz_date}\n"
                ),
                "host;x-amz-content-sha256;x-amz-date",
            ),
        };

        let canonical_request = format!(
            "{method}\n{canonical_uri}\n{canonical_query}\n{canonical_headers}\n{signed_headers}\n{payload_hash}"
        );
        let credential_scope = format!("{date_stamp}/{region}/{service}/aws4_request");
        let string_to_sign = format!(
            "AWS4-HMAC-SHA256\n{amz_date}\n{credential_scope}\n{}",
            hex::encode(Sha256::digest(canonical_request.as_bytes()))
        );

        let signing_key = derive_sigv4_key(&self.secret_access_key, &date_stamp, region, service);
        let signature = hex::encode(hmac_sha256(&signing_key, string_to_sign.as_bytes()));
        let auth_header = format!(
            "AWS4-HMAC-SHA256 Credential={}/{credential_scope}, SignedHeaders={signed_headers}, Signature={signature}",
            self.access_key_id
        );

        let mut headers = HeaderMap::new();
        if let Some(ct) = content_type {
            headers.insert(
                CONTENT_TYPE,
                HeaderValue::from_str(ct)
                    .map_err(|e| StorageError::UploadFailed(format!("Invalid content-type: {e}")))?,
            );
        }
        headers.insert(
            HeaderName::from_static("x-amz-content-sha256"),
            HeaderValue::from_str(&payload_hash).expect("hex sha256"),
        );
        headers.insert(
            HeaderName::from_static("x-amz-date"),
            HeaderValue::from_str(&amz_date).expect("iso timestamp"),
        );
        headers.insert(
            AUTHORIZATION,
            HeaderValue::from_str(&auth_header)
                .map_err(|e| StorageError::ConnectionFailed(format!("Invalid credentials: {e}")))?,
        );
        Ok((headers, canonical_query))
    }

    fn signed_headers(
        &self,
        method: &str,
        canonical_uri: &str,
        content_type: Option<&str>,
        payload: &[u8],
    ) -> Result<HeaderMap, StorageError> {
        let (headers, _) =
            self.signed_headers_with_query(method, canonical_uri, &[], content_type, payload)?;
        Ok(headers)
    }

    fn encoded_object_paths(&self, key: &str) -> (String, String) {
        let clean_key = key.trim_start_matches('/');
        let encoded_bucket = aws_uri_encode(&self.bucket, true);
        let encoded_key = aws_uri_encode(clean_key, false);
        let canonical_uri = format!("/{encoded_bucket}/{encoded_key}");
        let url = format!("{}{}", self.endpoint, canonical_uri);
        (canonical_uri, url)
    }

    /// Verifies bucket access via SigV4-signed `HEAD /{bucket}`.
    pub async fn test_connection(&self) -> Result<(), StorageError> {
        let encoded_bucket = aws_uri_encode(&self.bucket, true);
        let canonical_uri = format!("/{encoded_bucket}");
        let url = format!("{}{}", self.endpoint, canonical_uri);
        let headers = self.signed_headers("HEAD", &canonical_uri, None, &[])?;
        let client = Self::http_client()?;
        let resp = client
            .head(&url)
            .headers(headers)
            .send()
            .await
            .map_err(|e| StorageError::ConnectionFailed(e.to_string()))?;

        match resp.status().as_u16() {
            200..=299 => Ok(()),
            401 | 403 => Err(StorageError::ConnectionFailed(
                "Invalid R2 credentials or insufficient bucket permissions (HTTP 403).".into(),
            )),
            404 => Err(StorageError::ConnectionFailed(format!(
                "R2 bucket \"{}\" was not found (HTTP 404).",
                self.bucket
            ))),
            code => Err(StorageError::ConnectionFailed(format!("HTTP {code}"))),
        }
    }

    /// Lists all objects under `prefix` using S3 `ListObjectsV2` pagination.
    pub async fn list_objects(&self, prefix: &str) -> Result<Vec<R2ObjectEntry>, StorageError> {
        let client = Self::http_client()?;
        let encoded_bucket = aws_uri_encode(&self.bucket, true);
        let canonical_uri = format!("/{encoded_bucket}");
        let base_url = format!("{}{}", self.endpoint, canonical_uri);

        let mut continuation: Option<String> = None;
        let mut entries = Vec::new();

        loop {
            let mut query: Vec<(&str, &str)> = vec![("list-type", "2")];
            if !prefix.is_empty() {
                query.push(("prefix", prefix));
            }
            if let Some(ref tok) = continuation {
                query.push(("continuation-token", tok.as_str()));
            }

            let (headers, query_str) =
                self.signed_headers_with_query("GET", &canonical_uri, &query, None, &[])?;
            let url = if query_str.is_empty() {
                base_url.clone()
            } else {
                format!("{base_url}?{query_str}")
            };

            let resp = client
                .get(&url)
                .headers(headers)
                .send()
                .await
                .map_err(|e| StorageError::ConnectionFailed(e.to_string()))?;
            let status = resp.status();
            let xml = resp
                .text()
                .await
                .map_err(|e| StorageError::ConnectionFailed(e.to_string()))?;

            if !status.is_success() {
                return Err(StorageError::ConnectionFailed(format!(
                    "HTTP {status}: {xml}"
                )));
            }

            let page = parse_list_objects_v2_xml(&xml)?;
            entries.extend(page.entries);
            if page.truncated {
                if let Some(tok) = page.next_token.filter(|s| !s.is_empty()) {
                    continuation = Some(tok);
                    continue;
                }
            }
            break;
        }

        Ok(entries)
    }

    /// Downloads an object from R2 via SigV4-signed `GET /{bucket}/{key}`.
    pub async fn get_object(&self, key: &str) -> Result<Vec<u8>, StorageError> {
        let clean_key = key.trim_start_matches('/');
        if clean_key.is_empty() {
            return Err(StorageError::ConnectionFailed("Object key is empty".into()));
        }
        let (canonical_uri, url) = self.encoded_object_paths(clean_key);
        let headers = self.signed_headers("GET", &canonical_uri, None, &[])?;
        let client = Self::http_client()?;
        let resp = client
            .get(&url)
            .headers(headers)
            .send()
            .await
            .map_err(|e| StorageError::ConnectionFailed(e.to_string()))?;
        let status = resp.status();
        let bytes = resp
            .bytes()
            .await
            .map_err(|e| StorageError::ConnectionFailed(e.to_string()))?;
        if !status.is_success() {
            return Err(StorageError::ConnectionFailed(format!(
                "HTTP {status}: {}",
                String::from_utf8_lossy(&bytes)
            )));
        }
        Ok(bytes.to_vec())
    }

    /// Uploads an object to R2 via SigV4-signed `PUT /{bucket}/{key}`, returning its normalized ETag.
    pub async fn put_object(
        &self,
        key: &str,
        content_type: &str,
        bytes: Vec<u8>,
    ) -> Result<String, StorageError> {
        let clean_key = key.trim_start_matches('/');
        if clean_key.is_empty() {
            return Err(StorageError::UploadFailed("Object key is empty".into()));
        }
        let (canonical_uri, url) = self.encoded_object_paths(clean_key);
        let headers = self.signed_headers("PUT", &canonical_uri, Some(content_type), &bytes)?;
        let fallback_md5 = crate::core::r2_sync::md5_hex(&bytes);
        let client = Self::http_client()?;
        let resp = client
            .put(&url)
            .headers(headers)
            .body(bytes)
            .send()
            .await
            .map_err(|e| StorageError::UploadFailed(e.to_string()))?;

        let status = resp.status();
        let etag = resp
            .headers()
            .get(reqwest::header::ETAG)
            .and_then(|v| v.to_str().ok())
            .map(|s| s.trim().trim_matches('"').to_ascii_lowercase())
            .filter(|s| !s.is_empty())
            .unwrap_or(fallback_md5);
        if !status.is_success() {
            let body = resp.text().await.unwrap_or_default();
            return Err(StorageError::UploadFailed(format!("HTTP {status}: {body}")));
        }
        Ok(etag)
    }

    /// Deletes an object from R2 via SigV4-signed `DELETE /{bucket}/{key}`.
    pub async fn delete_object(&self, key: &str) -> Result<(), StorageError> {
        let clean_key = key.trim_start_matches('/');
        if clean_key.is_empty() {
            return Ok(());
        }
        let (canonical_uri, url) = self.encoded_object_paths(clean_key);
        let headers = self.signed_headers("DELETE", &canonical_uri, None, &[])?;
        let client = Self::http_client()?;
        let resp = client
            .delete(&url)
            .headers(headers)
            .send()
            .await
            .map_err(|e| StorageError::DeleteFailed(e.to_string()))?;

        if resp.status().is_success() || resp.status().as_u16() == 404 {
            return Ok(());
        }
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        Err(StorageError::DeleteFailed(format!("HTTP {status}: {body}")))
    }

    /// `GET /{bucket}/{key}` with `If-None-Match`: nothing is downloaded while the object is unchanged.
    pub async fn get_object_if_changed(
        &self,
        key: &str,
        etag: Option<&str>,
    ) -> Result<ConditionalObject, StorageError> {
        let (canonical_uri, url) = self.encoded_object_paths(key.trim_start_matches('/'));
        let headers = self.signed_headers("GET", &canonical_uri, None, &[])?;
        let mut req = Self::http_client()?.get(&url).headers(headers);
        if let Some(tag) = etag.map(str::trim).filter(|s| !s.is_empty()) {
            req = req.header(reqwest::header::IF_NONE_MATCH, format!("\"{}\"", tag.trim_matches('"')));
        }
        let resp = req
            .send()
            .await
            .map_err(|e| StorageError::ConnectionFailed(e.to_string()))?;
        let status = resp.status().as_u16();
        let new_etag = resp
            .headers()
            .get(reqwest::header::ETAG)
            .and_then(|v| v.to_str().ok())
            .map(|s| s.trim().trim_matches('"').to_ascii_lowercase())
            .unwrap_or_default();
        match status {
            304 => Ok(ConditionalObject::NotModified),
            404 => Ok(ConditionalObject::Missing),
            200..=299 => {
                let bytes = resp
                    .bytes()
                    .await
                    .map_err(|e| StorageError::ConnectionFailed(e.to_string()))?
                    .to_vec();
                let etag = if new_etag.is_empty() { crate::core::r2_sync::md5_hex(&bytes) } else { new_etag };
                Ok(ConditionalObject::Found { bytes, etag })
            }
            code => {
                let body = resp.text().await.unwrap_or_default();
                Err(StorageError::ConnectionFailed(format!("HTTP {code}: {body}")))
            }
        }
    }

    /// Bucket names the keys can see (`GET /`). Keys made for one bucket get a 403 here.
    pub async fn list_buckets(&self) -> Result<Vec<String>, StorageError> {
        let headers = self.signed_headers("GET", "/", None, &[])?;
        let resp = Self::http_client()?
            .get(format!("{}/", self.endpoint))
            .headers(headers)
            .send()
            .await
            .map_err(|e| StorageError::ConnectionFailed(e.to_string()))?;
        let status = resp.status();
        let xml = resp
            .text()
            .await
            .map_err(|e| StorageError::ConnectionFailed(e.to_string()))?;
        if !status.is_success() {
            return Err(StorageError::ConnectionFailed(format!("HTTP {status}")));
        }
        let mut names = Vec::new();
        let mut cursor = xml.as_str();
        while let Some(start) = cursor.find("<Bucket>") {
            let after = &cursor[start + "<Bucket>".len()..];
            let Some(end) = after.find("</Bucket>") else { break };
            if let Some(name) = extract_xml_tag(&after[..end], "Name") {
                names.push(unescape_xml(name));
            }
            cursor = &after[end..];
        }
        Ok(names)
    }

    /// Extracts the R2 object key if `url` belongs to this bucket's public base URL or endpoint.
    pub fn key_from_url(&self, url: &str) -> Option<String> {
        let base_url = url.trim().split(['?', '#']).next().unwrap_or("");
        if let Some(public_base) = &self.public_base_url {
            if let Some(rest) = base_url.strip_prefix(public_base.as_str()) {
                if rest.starts_with('/') {
                    let key = rest.trim_start_matches('/');
                    if !key.is_empty() {
                        return Some(key.to_string());
                    }
                }
            }
        }
        let endpoint_prefix = format!("{}/{}", self.endpoint, self.bucket);
        if let Some(rest) = base_url.strip_prefix(&endpoint_prefix) {
            if rest.starts_with('/') {
                let key = rest.trim_start_matches('/');
                if !key.is_empty() {
                    return Some(key.to_string());
                }
            }
        }
        None
    }
}

#[async_trait]
impl StorageProvider for R2StorageProvider {
    async fn upload_asset(
        &self,
        filename_hint: &str,
        mime_type: &str,
        bytes: Vec<u8>,
    ) -> Result<UploadedAsset, StorageError> {
        let ext = extension_from_mime(mime_type);
        let safe_stem: String = filename_hint
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .take(32)
            .collect();
        let stem = if safe_stem.is_empty() {
            "image"
        } else {
            &safe_stem
        };
        let now = Utc::now();
        let date_prefix = now.format("%Y/%m").to_string();
        let key = format!("nib/{date_prefix}/{}-{stem}.{ext}", uuid::Uuid::new_v4().simple());

        let (_, url) = self.encoded_object_paths(&key);
        self.put_object(&key, mime_type, bytes.clone()).await?;

        let public_url = match &self.public_base_url {
            Some(base) => format!("{base}/{key}"),
            None => url,
        };

        Ok(UploadedAsset {
            key,
            url: public_url,
            mime_type: mime_type.to_string(),
            bytes: bytes.len(),
            synced: true,
        })
    }

    async fn soft_delete(&self, _key: &str) -> Result<(), StorageError> {
        Ok(())
    }

    async fn restore(&self, _key: &str) -> Result<(), StorageError> {
        Ok(())
    }

    async fn purge_expired(&self) -> Result<usize, StorageError> {
        Ok(0)
    }
}

fn aws_uri_encode(input: &str, encode_slash: bool) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.as_bytes() {
        let is_unreserved = byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~');
        if is_unreserved || (!encode_slash && *byte == b'/') {
            out.push(*byte as char);
        } else {
            out.push_str(&format!("%{:02X}", byte));
        }
    }
    out
}

struct ListObjectsPage {
    entries: Vec<R2ObjectEntry>,
    truncated: bool,
    next_token: Option<String>,
}

fn unescape_xml(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after = &rest[amp + 1..];
        if let Some(semi) = after.find(';') {
            let ent = &after[..semi];
            let decoded = match ent {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                _ if ent.starts_with("#x") || ent.starts_with("#X") => {
                    u32::from_str_radix(&ent[2..], 16).ok().and_then(char::from_u32)
                }
                _ if ent.starts_with('#') => ent[1..].parse::<u32>().ok().and_then(char::from_u32),
                _ => None,
            };
            if let Some(ch) = decoded {
                out.push(ch);
                rest = &after[semi + 1..];
                continue;
            }
        }
        out.push('&');
        rest = after;
    }
    out.push_str(rest);
    out
}

fn extract_xml_tag<'a>(src: &'a str, tag: &str) -> Option<&'a str> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let start = src.find(&open)? + open.len();
    let end = src[start..].find(&close)?;
    Some(&src[start..start + end])
}

fn parse_list_objects_v2_xml(xml: &str) -> Result<ListObjectsPage, StorageError> {
    let truncated = extract_xml_tag(xml, "IsTruncated")
        .map(|v| v.trim().eq_ignore_ascii_case("true"))
        .unwrap_or(false);
    let next_token = extract_xml_tag(xml, "NextContinuationToken").map(unescape_xml);

    let mut entries = Vec::new();
    let mut cursor = xml;
    while let Some(start) = cursor.find("<Contents>") {
        let after_start = &cursor[start + "<Contents>".len()..];
        let Some(end) = after_start.find("</Contents>") else {
            break;
        };
        let block = &after_start[..end];
        if let Some(raw_key) = extract_xml_tag(block, "Key") {
            let key = unescape_xml(raw_key);
            let etag = extract_xml_tag(block, "ETag")
                .map(|raw| {
                    unescape_xml(raw)
                        .trim()
                        .trim_matches('"')
                        .to_ascii_lowercase()
                })
                .unwrap_or_default();
            let size = extract_xml_tag(block, "Size")
                .and_then(|s| s.trim().parse::<u64>().ok())
                .unwrap_or(0);
            let last_modified = extract_xml_tag(block, "LastModified")
                .map(|s| s.trim().to_string())
                .unwrap_or_default();
            entries.push(R2ObjectEntry { key, etag, size, last_modified });
        }
        cursor = &after_start[end + "</Contents>".len()..];
    }

    Ok(ListObjectsPage {
        entries,
        truncated,
        next_token,
    })
}

fn extension_from_mime(mime: &str) -> &'static str {
    match mime.to_lowercase().as_str() {
        "image/webp" => "webp",
        "image/png" => "png",
        "image/jpeg" | "image/jpg" => "jpg",
        "image/gif" => "gif",
        "image/avif" => "avif",
        "image/svg+xml" => "svg",
        _ => "bin",
    }
}

fn hmac_sha256(key: &[u8], data: &[u8]) -> Vec<u8> {
    let mut mac = HmacSha256::new_from_slice(key).expect("HMAC can take key of any size");
    mac.update(data);
    mac.finalize().into_bytes().to_vec()
}

fn derive_sigv4_key(secret: &str, date: &str, region: &str, service: &str) -> Vec<u8> {
    let k_date = hmac_sha256(format!("AWS4{secret}").as_bytes(), date.as_bytes());
    let k_region = hmac_sha256(&k_date, region.as_bytes());
    let k_service = hmac_sha256(&k_region, service.as_bytes());
    hmac_sha256(&k_service, b"aws4_request")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};

    fn start_mock_r2(status: u16) -> (String, Arc<Mutex<Vec<(String, String, String)>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let recorded = Arc::new(Mutex::new(Vec::new()));
        let shared = Arc::clone(&recorded);
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut req_line = String::new();
                if reader.read_line(&mut req_line).unwrap_or(0) == 0 {
                    continue;
                }
                let mut len = 0usize;
                let mut auth = String::new();
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if line.trim().is_empty() {
                        break;
                    }
                    let lower = line.to_lowercase();
                    if let Some(v) = lower.strip_prefix("content-length:") {
                        len = v.trim().parse().unwrap_or(0);
                    }
                    if let Some(v) = lower.strip_prefix("authorization:") {
                        auth = v.trim().to_string();
                    }
                }
                let mut body = vec![0u8; len];
                let _ = reader.read_exact(&mut body);
                let mut parts = req_line.split_whitespace();
                let method = parts.next().unwrap_or("").to_string();
                let path = parts.next().unwrap_or("").to_string();
                shared.lock().unwrap().push((method, path, auth));
                let _ = write!(&stream, "HTTP/1.1 {status} OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            }
        });
        (endpoint, recorded)
    }

    fn provider_at(endpoint: String, public_base: Option<&str>) -> R2StorageProvider {
        R2StorageProvider {
            endpoint,
            bucket: "notes-media".into(),
            public_base_url: public_base.map(|s| s.to_string()),
            access_key_id: "AKIA1234".into(),
            secret_access_key: "SECRET5678".into(),
        }
    }

    #[test]
    fn key_from_url_extracts_public_and_endpoint_keys() {
        let r2 = provider_at(
            "https://acc.r2.cloudflarestorage.com".into(),
            Some("https://img.example.com"),
        );
        assert_eq!(
            r2.key_from_url("https://img.example.com/nib/2026/12/abc-shot.webp"),
            Some("nib/2026/12/abc-shot.webp".into())
        );
        assert_eq!(
            r2.key_from_url("https://acc.r2.cloudflarestorage.com/notes-media/nib/a.png?v=1"),
            Some("nib/a.png".into())
        );
        assert_eq!(r2.key_from_url("https://other.example.com/a.png"), None);
        assert_eq!(r2.key_from_url("./images/a.png"), None);
    }

    #[test]
    fn r2_head_upload_and_delete_use_sigv4() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let (endpoint, recorded) = start_mock_r2(204);
        let r2 = provider_at(endpoint, Some("https://cdn.example.com"));

        rt.block_on(async {
            r2.test_connection().await.unwrap();
            let uploaded = r2
                .upload_asset("shot", "image/webp", b"webpbytes".to_vec())
                .await
                .unwrap();
            assert!(uploaded.url.starts_with("https://cdn.example.com/nib/"));
            r2.delete_object(&uploaded.key).await.unwrap();
        });

        let calls = recorded.lock().unwrap();
        assert_eq!(calls[0].0, "HEAD");
        assert_eq!(calls[0].1, "/notes-media");
        assert!(calls[0].2.starts_with("aws4-hmac-sha256 "));
        assert_eq!(calls[1].0, "PUT");
        assert!(calls[1].1.starts_with("/notes-media/nib/"));
        assert_eq!(calls[2].0, "DELETE");
        assert!(calls[2].1.starts_with("/notes-media/nib/"));

        let (err_endpoint, _) = start_mock_r2(403);
        let bad_r2 = provider_at(err_endpoint, None);
        let err = rt.block_on(bad_r2.test_connection()).unwrap_err().to_string();
        assert!(err.contains("403"), "{err}");
    }

    #[test]
    fn list_objects_pagination_and_xml_unescape_work() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let requests = Arc::new(Mutex::new(Vec::<String>::new()));
        let reqs_bg = Arc::clone(&requests);

        std::thread::spawn(move || {
            for (idx, stream) in listener.incoming().flatten().take(3).enumerate() {
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut req_line = String::new();
                reader.read_line(&mut req_line).unwrap();
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if line.trim().is_empty() {
                        break;
                    }
                }
                reqs_bg.lock().unwrap().push(req_line.clone());

                if req_line.contains("continuation-token=tok1") {
                    let xml = "<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>vault/%E6%97%A5%E6%9C%AC%E8%AA%9E.md</Key><ETag>&quot;abc123&quot;</ETag><Size>42</Size></Contents></ListBucketResult>";
                    let _ = write!(&stream, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", xml.len(), xml);
                } else if req_line.contains("list-type=2") {
                    let xml = "<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>tok1</NextContinuationToken><Contents><Key>vault/A &amp; B.md</Key><ETag>&quot;DEF456&quot;</ETag><Size>12</Size></Contents></ListBucketResult>";
                    let _ = write!(&stream, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", xml.len(), xml);
                } else if idx == 2 {
                    let body = b"hello note";
                    let _ = write!(&stream, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
                    let _ = (&stream).write_all(body);
                }
            }
        });

        let r2 = provider_at(endpoint, None);
        let listed = rt.block_on(r2.list_objects("vault/")).unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].key, "vault/A & B.md");
        assert_eq!(listed[0].etag, "def456");
        assert_eq!(listed[0].size, 12);
        assert_eq!(listed[1].key, "vault/%E6%97%A5%E6%9C%AC%E8%AA%9E.md");
        assert_eq!(listed[1].etag, "abc123");

        let got = rt.block_on(r2.get_object("vault/日本語 ノート.md")).unwrap();
        assert_eq!(got, b"hello note");

        let reqs = requests.lock().unwrap();
        assert!(reqs[0].contains("list-type=2") && reqs[0].contains("prefix=vault%2F"));
        assert!(reqs[2].contains("/notes-media/vault/%E6%97%A5%E6%9C%AC%E8%AA%9E%20%E3%83%8E%E3%83%BC%E3%83%88.md"));
    }
}
