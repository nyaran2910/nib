//! Line-based three-way merge (diff3) for notes changed on two devices since the last sync.
//!
//! Edits to different lines are combined, as Obsidian Sync does. When both sides changed the same
//! lines differently the merge gives up and the caller keeps a conflict copy instead, so no text
//! is ever lost or silently duplicated.

/// Lines kept with their line endings, so the merged text keeps them too.
fn lines(text: &str) -> Vec<&str> {
    text.split_inclusive('\n').collect()
}

/// For each line of `a`, the index of the line of `b` it is paired with in a longest common
/// subsequence. Common prefix and suffix are paired first, the middle by dynamic programming.
/// Returns `None` when the changed middle is too large to compare.
fn lcs_pairs(a: &[&str], b: &[&str]) -> Option<Vec<Option<usize>>> {
    let mut out = vec![None; a.len()];
    let mut start = 0;
    while start < a.len() && start < b.len() && a[start] == b[start] {
        out[start] = Some(start);
        start += 1;
    }
    let (mut end_a, mut end_b) = (a.len(), b.len());
    while end_a > start && end_b > start && a[end_a - 1] == b[end_b - 1] {
        end_a -= 1;
        end_b -= 1;
        out[end_a] = Some(end_b);
    }
    let (n, m) = (end_a - start, end_b - start);
    if n == 0 || m == 0 {
        return Some(out);
    }
    if n.saturating_mul(m) > 4_000_000 {
        return None;
    }
    // dp[i][j]: LCS length of a[start+i..end_a] and b[start+j..end_b]
    let width = m + 1;
    let mut dp = vec![0u32; (n + 1) * width];
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            dp[i * width + j] = if a[start + i] == b[start + j] {
                dp[(i + 1) * width + j + 1] + 1
            } else {
                dp[(i + 1) * width + j].max(dp[i * width + j + 1])
            };
        }
    }
    let (mut i, mut j) = (0, 0);
    while i < n && j < m {
        if a[start + i] == b[start + j] {
            out[start + i] = Some(start + j);
            i += 1;
            j += 1;
        } else if dp[(i + 1) * width + j] >= dp[i * width + j + 1] {
            i += 1;
        } else {
            j += 1;
        }
    }
    Some(out)
}

/// Merges `local` and `remote`, both edited from `base`. `None` when the same lines were changed
/// differently on both sides (or the texts are too large to compare).
pub fn merge3(base: &str, local: &str, remote: &str) -> Option<String> {
    if local == remote || remote == base {
        return Some(local.to_string());
    }
    if local == base {
        return Some(remote.to_string());
    }
    // A missing final newline is not an edit of the last line
    let with_nl = |s: &str| if s.is_empty() || s.ends_with('\n') { s.to_string() } else { format!("{s}\n") };
    let (base_n, local_n, remote_n) = (with_nl(base), with_nl(local), with_nl(remote));
    let merged = merge_lines(&base_n, &local_n, &remote_n)?;
    let keep_nl = local.is_empty() || local.ends_with('\n') || remote.ends_with('\n');
    Some(if keep_nl { merged } else { merged.trim_end_matches('\n').to_string() })
}

fn merge_lines(base: &str, local: &str, remote: &str) -> Option<String> {
    if local == remote || remote == base {
        return Some(local.to_string());
    }
    if local == base {
        return Some(remote.to_string());
    }
    let (o, a, b) = (lines(base), lines(local), lines(remote));
    let ma = lcs_pairs(&o, &a)?;
    let mb = lcs_pairs(&o, &b)?;

    let mut out = String::with_capacity(local.len().max(remote.len()));
    let (mut io, mut ia, mut ib) = (0usize, 0usize, 0usize);
    loop {
        // Lines the three agree on are copied as they are
        while io < o.len() && ma[io] == Some(ia) && mb[io] == Some(ib) {
            out.push_str(o[io]);
            io += 1;
            ia += 1;
            ib += 1;
        }
        // The next line of base both sides still have ends the changed stretch
        let next = (io..o.len()).find(|&j| {
            matches!((ma[j], mb[j]), (Some(x), Some(y)) if x >= ia && y >= ib)
        });
        let (jo, ja, jb) = match next {
            Some(j) => (j, ma[j].unwrap(), mb[j].unwrap()),
            None => (o.len(), a.len(), b.len()),
        };
        let (co, ca, cb) = (&o[io..jo], &a[ia..ja], &b[ib..jb]);
        if ca == co {
            cb.iter().for_each(|l| out.push_str(l));
        } else if cb == co || ca == cb {
            ca.iter().for_each(|l| out.push_str(l));
        } else {
            return None;
        }
        if next.is_none() {
            break;
        }
        io = jo;
        ia = ja;
        ib = jb;
    }
    Some(out)
}

/// Notes the merge is tried for; other files keep a conflict copy.
pub fn is_mergeable(rel: &str) -> bool {
    let lower = rel.to_ascii_lowercase();
    [".md", ".markdown", ".txt", ".mdx"].iter().any(|ext| lower.ends_with(ext))
}

#[cfg(test)]
mod tests {
    use super::merge3;

    #[test]
    fn edits_to_different_lines_are_combined() {
        let base = "# Title\n\none\ntwo\nthree\n";
        let local = "# Title\n\none (phone)\ntwo\nthree\n";
        let remote = "# Title\n\none\ntwo\nthree (mac)\nfour\n";
        assert_eq!(
            merge3(base, local, remote).as_deref(),
            Some("# Title\n\none (phone)\ntwo\nthree (mac)\nfour\n")
        );
    }

    #[test]
    fn the_same_edit_on_both_sides_is_kept_once() {
        let base = "a\nb\n";
        let both = "a\nb changed\n";
        assert_eq!(merge3(base, both, both).as_deref(), Some(both));
    }

    #[test]
    fn different_edits_to_one_line_do_not_merge() {
        assert_eq!(merge3("a\nb\nc\n", "a\nB1\nc\n", "a\nB2\nc\n"), None);
    }

    #[test]
    fn additions_at_both_ends_merge() {
        let base = "middle\n";
        assert_eq!(
            merge3(base, "top\nmiddle\n", "middle\nbottom\n").as_deref(),
            Some("top\nmiddle\nbottom\n")
        );
    }

    #[test]
    fn deletion_and_edit_elsewhere_merge() {
        let base = "1\n2\n3\n4\n5\n";
        assert_eq!(
            merge3(base, "1\n3\n4\n5\n", "1\n2\n3\n4\n5!\n").as_deref(),
            Some("1\n3\n4\n5!\n")
        );
    }

    #[test]
    fn appends_at_the_same_place_conflict() {
        assert_eq!(merge3("a\n", "a\nx\n", "a\ny\n"), None);
    }

    #[test]
    fn a_lost_final_newline_is_not_an_edit() {
        let base = "# T\n\nmiddle\nlast\n";
        assert_eq!(
            merge3(base, "# T\n\nmiddle\nlast (mac)\n", "# T (phone)\n\nmiddle\nlast").as_deref(),
            Some("# T (phone)\n\nmiddle\nlast (mac)\n")
        );
    }

    #[test]
    fn text_without_final_newline_merges() {
        assert_eq!(
            merge3("a\nb\nc", "A\nb\nc", "a\nb\nC").as_deref(),
            Some("A\nb\nC")
        );
    }
}
