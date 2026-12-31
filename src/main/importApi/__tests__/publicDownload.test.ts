import { matchesMediaHeader } from '../importFromRemote';
import { expect, it } from 'vitest';
import { publicAddress, publicTarget } from '../publicDownload';
import { rewritePlaylist } from '../hlsRelay';

it.each(['127.0.0.1', '::1', '::ffff:127.0.0.1', '10.0.0.1', '169.254.1.1', '192.168.10.1', 'fc00::1', 'fe80::1'])(
  'rejects non-public IP %s', address => expect(publicAddress(address)).toBe(false)
);
it('permits public addresses', () => {
  expect(publicAddress('1.1.1.1')).toBe(true);
  expect(publicAddress('2606:4700:4700::1111')).toBe(true);
});
it.each(['file:///example', 'http://localhost:80/', 'https://user@example.invalid'])(
  'rejects invalid import target %s', async url => expect(publicTarget(url)).rejects.toThrow()
);
it('rewrites nested HLS playlists, keys and segments', () => {
  const text = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=200\nvariant.m3u8\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\npart.ts';
  const output = rewritePlaylist(text, (_, kind) => '/' + kind);
  expect(output).toContain('/playlist');
  expect(output).toContain('URI="/key"');
  expect(output).toContain('/segment');
  expect(output).not.toContain('part.ts');
});

it('checks image and video headers instead of accepting an extension alone', () => {
  expect(matchesMediaHeader('.jpg', Buffer.from('<html>'))).toBe(false);
  expect(matchesMediaHeader('.png', Buffer.from('89504e470d0a1a0a', 'hex'))).toBe(true);
  expect(matchesMediaHeader('.mp4', Buffer.from('0000002066747970', 'hex'))).toBe(true);
  expect(matchesMediaHeader('.webp', Buffer.from('RIFF1234AVI '))).toBe(false);
});
