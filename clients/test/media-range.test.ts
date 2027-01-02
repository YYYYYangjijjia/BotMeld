import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Api } from '../src/api.ts';
import { mediaReader } from '../src/media-range.ts';
import type { Stored } from '../src/files.ts';

const end = 2 ** 32 + 1;
const source = {
  location: { projectId: 'project' },
  path: 'movie.mp4',
  item: {
    bytes: end,
    revision: 'original',
    name: 'movie.mp4',
    folder: false,
    updatedAt: 1,
  },
};

test('a large movie seeks past 4 GiB, retries the exact range and stops on navigation', async () => {
  let active = true;
  const offsets: number[] = [];
  const api = {
    call: async (_: string, { offset, revision }: { offset: number; revision: string }) => {
      offsets.push(offset);
      if (offsets.length === 1) throw Error('connection_lost');
      return { bytes: end, revision, offset, content: 'YQ==' };
    },
  } as unknown as Api;
  const stream = mediaReader(api, source, () => active);
  assert.equal(new Uint8Array(await stream.read(end - 1))[0], 97);
  active = false;
  await assert.rejects(stream.read(0), /connection_lost/);
  assert.deepEqual(offsets, [end - 1, end - 1]);
});

test('revision changes, out-of-range seeks and loss of scope never supply frames', async () => {
  let active = true,
    calls = 0;
  const api = {
    call: async () => {
      if (++calls === 2) active = false;
      return { bytes: end, revision: calls === 1 ? 'new' : 'original', offset: end - 1, content: 'YQ==' };
    },
  } as unknown as Api;
  const stream = mediaReader(api, source, () => active);
  await assert.rejects(stream.read(end), /invalid_chunk/);
  await assert.rejects(stream.read(end - 1), /project_file_changed/);
  await assert.rejects(stream.read(end - 1), /connection_lost/);
  assert.equal(calls, 2);
});

test('chat media keeps one reader across seeks and refuses mismatched offsets', async () => {
  const readers = new Set<string>();
  const api = {
    call: async (route: string, { reader, id, offset }: { reader: string; id: string; offset: number }) => {
      assert.equal(route, 'upload');
      readers.add(reader);
      return { id, offset: end - 1, content: offset ? 'YQ==' : 'Yg==' };
    },
  } as unknown as Api;
  const stream = mediaReader(api, { attachment: { id: 'a', bytes: end } as Stored }, () => true);
  assert.equal((await stream.read(end - 1)).byteLength, 1);
  await assert.rejects(stream.read(0), /attachment_changed/);
  assert.equal(readers.size, 1);
});
