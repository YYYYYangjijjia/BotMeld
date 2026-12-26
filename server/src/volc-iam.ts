import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { parseEnv } from 'node:util';
import { Fault } from './common.ts';
import type { BillingAuth } from './monitors/accounts.ts';

// Consume only the IAM pair. Never source this file or export its contents to child processes.
export function takeVolcIam(
  env: NodeJS.ProcessEnv,
  file = env.BOTMELD_VOLC_IAM_FILE,
): BillingAuth | undefined {
  let accessKey = env.BOTMELD_VOLC_BILLING_AK;
  let secretKey = env.BOTMELD_VOLC_BILLING_SK;
  delete env.BOTMELD_VOLC_BILLING_AK;
  delete env.BOTMELD_VOLC_BILLING_SK;
  delete env.BOTMELD_VOLC_IAM_FILE;
  if (file !== undefined) {
    if (!isAbsolute(file) || realpathSync(file) !== file) throw new Fault('private_env_file_required');
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const st = fstatSync(fd);
      if (
        !st.isFile() ||
        st.nlink !== 1 ||
        st.uid !== process.getuid!() ||
        st.mode & 0o077 ||
        st.size > 128 * 1024
      )
        throw new Fault('private_env_file_required');
      const vars = parseEnv(readFileSync(fd, 'utf8'));
      accessKey = vars.BOTMELD_VOLC_BILLING_AK;
      secretKey = vars.BOTMELD_VOLC_BILLING_SK;
      if (!accessKey || !secretKey) throw new Fault('missing_iam');
    } finally {
      closeSync(fd);
    }
  }
  return accessKey && secretKey ? { accessKey, secretKey } : undefined;
}
