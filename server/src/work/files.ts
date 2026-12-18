import {
  constants,
  closeSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { projectFiles } from '../project-files.ts';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Fault, inputText, safeId } from '../common.ts';
import type { Artifact, Scope, Task } from './model.ts';

const hash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

// Only server-generated paths are addressable. The native engine remains
// read-only. Its report tool can submit Markdown, never a destination path.
export class WorkFiles {
  private readonly root: string;
  constructor(root: string) {
    this.root = realpathSync(root);
  }

  browse(projectId: string, path: string) {
    return projectFiles(this.root, safeId(projectId), path);
  }
  private directory(scope: Scope, create: boolean, reports = false) {
    const parts = [scope.kind === 'private' ? 'bots' : 'projects', safeId(scope.id), 'workspace'];
    if (reports) parts.push('reports');
    let dir = this.root;
    for (const part of parts) {
      dir = join(dir, part);
      if (create && !lstatSync(dir, { throwIfNoEntry: false })) mkdirSync(dir, { mode: 0o700 });
      const info = lstatSync(dir, { throwIfNoEntry: false });
      if (
        !info?.isDirectory() ||
        info.uid !== process.getuid!() ||
        info.mode & 0o022 ||
        realpathSync(dir) !== dir
      )
        throw new Fault('unsafe_work_directory', 409);
    }
    return dir;
  }

  workspace(scope: Scope) {
    return this.directory(scope, true);
  }

  write(t: Task, summary: string, markdown: string): Artifact {
    inputText(summary, 1200);
    inputText(markdown, 128_000);
    const digest = hash(markdown);
    const name = safeId(t.id) + '-v' + t.version + '-' + digest.slice(0, 12) + '.md';
    const file = join(this.directory(t.scope, true, true), name);
    const artifact = { version: t.version, name, digest, bytes: Buffer.byteLength(markdown), summary };
    // A crash between publishing the immutable file and committing its
    // reference can leave an orphan. Only reuse identical, verified bytes.
    if (!lstatSync(file, { throwIfNoEntry: false })) {
      const fd = openSync(file, 'wx', 0o600);
      try {
        writeFileSync(fd, markdown);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    }
    this.read(t, artifact);
    return artifact;
  }
  read(t: Task, report: Artifact) {
    const expected = safeId(t.id) + '-v' + report.version + '-' + report.digest.slice(0, 12) + '.md';
    if (report.name !== expected || !/^[a-f0-9]{64}$/.test(report.digest))
      throw new Fault('invalid_report', 409);
    const file = join(this.directory(t.scope, false, true), expected);
    const info = lstatSync(file, { throwIfNoEntry: false });
    if (
      !info?.isFile() ||
      info.size !== report.bytes ||
      info.size > 512 * 1024 ||
      info.nlink !== 1 ||
      info.uid !== process.getuid!()
    )
      throw new Fault('report_unavailable', 409);
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (stat.ino !== info.ino || stat.dev !== info.dev) throw new Fault('report_unavailable', 409);
      const content = readFileSync(fd);
      if (hash(content) !== report.digest) throw new Fault('report_changed', 409);
      return content.toString('utf8');
    } finally {
      closeSync(fd);
    }
  }
}
