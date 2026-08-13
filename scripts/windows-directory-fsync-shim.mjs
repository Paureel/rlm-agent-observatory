import fs, { fstatSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";

if (process.platform === "win32" && !globalThis.__recursopusDirectoryFsyncShim) {
  const original = fs.fsyncSync.bind(fs);
  fs.fsyncSync = (descriptor) => {
    try {
      return original(descriptor);
    } catch (error) {
      const code = error && typeof error === "object" ? error.code : undefined;
      const unsupported = code === "EPERM" || code === "EINVAL" || code === "ENOTSUP";
      let directory = false;
      try {
        directory = fstatSync(descriptor).isDirectory();
      } catch {
        directory = false;
      }
      if (unsupported && directory) return;
      throw error;
    }
  };
  globalThis.__recursopusDirectoryFsyncShim = true;
  syncBuiltinESMExports();
}
