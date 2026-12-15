import { execFileSync } from "node:child_process";
import { createPrivateKey, X509Certificate } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";

// Only the operator creates a certificate. OpenSSL writes both PEM blocks to
// the pipe and no shell, certificate store or standalone key file is involved.
export function certificate(host: string) {
  const paths = process.platform === "win32"
    ? [join(process.env.ProgramFiles || "C:\\Program Files", "Git", "usr", "bin", "openssl.exe")]
    : ["/usr/bin/openssl", "/usr/local/bin/openssl", "/opt/homebrew/bin/openssl"];
  const binary = paths.find(path => existsSync(path));
  if (!binary) throw new Error("OPENSSL_REQUIRED");
  try {
    const pem = execFileSync(binary, ["req", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
      "-nodes", "-x509", "-keyout", "-", "-sha256", "-days", "2", "-subj", "/CN=Oscilla",
      "-addext", "subjectAltName=IP:" + host, "-addext", "basicConstraints=critical,CA:FALSE",
      "-addext", "extendedKeyUsage=serverAuth", "-addext", "keyUsage=critical,digitalSignature"], {
      windowsHide: true, encoding: "utf8", timeout: 10_000, maxBuffer: 8192, stdio: ["ignore", "pipe", "pipe"],
      env: { SystemRoot: process.env.SystemRoot },
    });
    const cert = new X509Certificate(pem);
    const key = createPrivateKey(pem);
    if (!cert.checkPrivateKey(key)) throw new Error("CERTIFICATE");
    return { cert: cert.raw.toString("base64url"), key: key.export({ format: "pem", type: "pkcs8" }).toString() };
  } catch { throw new Error("CERTIFICATE"); }
}
