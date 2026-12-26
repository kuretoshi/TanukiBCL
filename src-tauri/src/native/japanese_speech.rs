//! Load the same local SenseVoice adaptation for OBS and game roles.
use flate2::read::GzDecoder;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
    sync::OnceLock,
};

const GRAPH: &str = "sensevoice/model.int8.onnx";
const SHA: &str = "d5db4d0fed6b3f127a069b8705a215d519e47c093b39493948d4278521b6a1be";
const GZIP: &[u8] = include_bytes!("../../../resources/speech-ja/ja-v1.onnx.gz");
const FILES: [(&str, &str, &str); 3] = [
    (
        GRAPH,
        "sensevoice/shared.onnx",
        "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51",
    ),
    (
        "sensevoice/tokens.txt",
        "sensevoice/tokens.txt",
        "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc",
    ),
    (
        "silero_vad.onnx",
        "silero_vad.onnx",
        "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6",
    ),
];

fn verify(path: PathBuf, expected: &str) -> io::Result<()> {
    let mut hash = Sha256::new();
    let mut input = fs::File::open(path)?;
    io::copy(&mut input, &mut hash)?;
    if format!("{:x}", hash.finalize()) != expected {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(())
}

fn stage(root: &Path, dir: &Path, temp: &Path) -> io::Result<()> {
    fs::create_dir(temp.join("sensevoice"))?;
    for (source, link, _) in FILES {
        fs::hard_link(root.join(source), temp.join(link))?;
    }
    let mut bytes = Vec::new();
    GzDecoder::new(GZIP).take(2734188).read_to_end(&mut bytes)?;
    if format!("{:x}", Sha256::digest(&bytes)) != SHA {
        return Err(io::ErrorKind::InvalidData.into());
    }
    fs::write(temp.join(GRAPH), bytes)?;
    let ready = serde_json::json!({"model":FILES[0].2,"graph":SHA});
    fs::write(temp.join("ready.json"), ready.to_string())?;
    match fs::rename(temp, dir) {
        Err(_) if dir.is_dir() => Ok(()),
        result => result,
    }
}

fn prepare(root: &Path) -> io::Result<PathBuf> {
    let parent = root
        .parent()
        .and_then(Path::parent)
        .ok_or(io::ErrorKind::InvalidInput)?
        .join("ObsCaptions");
    let dir = parent.join("ja-v1");
    for (name, _, sha) in FILES {
        verify(root.join(name), sha)?;
    }
    if !dir.exists() {
        fs::create_dir_all(&parent)?;
        let mut nonce = [0; 12];
        getrandom::fill(&mut nonce).map_err(|_| io::ErrorKind::Other)?;
        let temp = parent.join(format!("ja-v1.{nonce:x?}"));
        fs::create_dir(&temp)?;
        let result = stage(root, &dir, &temp);
        let _ = fs::remove_dir_all(temp);
        result?;
    }
    verify(dir.join(GRAPH), SHA)?;
    for (_, name, sha) in FILES {
        verify(dir.join(name), sha)?;
    }
    Ok(dir)
}

pub fn model(root: PathBuf) -> PathBuf {
    static MODEL: OnceLock<PathBuf> = OnceLock::new();
    MODEL.get_or_init(|| prepare(&root).unwrap_or(root)).clone()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bundled_graph_matches_shared_japanese_model() {
        let mut bytes = Vec::new();
        GzDecoder::new(GZIP).read_to_end(&mut bytes).unwrap();
        assert_eq!(format!("{:x}", Sha256::digest(bytes)), SHA);
    }
}
