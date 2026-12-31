import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { extractDocumentText } from './document-intelligence.service.js';

function crc32(data: Buffer) {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeZip(entries: Array<{ name: string; content: string }>) {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const data = Buffer.from(entry.content);
    const compressed = deflateRawSync(data);
    const crc = crc32(data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(8, 8);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(compressed.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(name.length, 26);
    local.push(header, name, compressed);

    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50, 0);
    directory.writeUInt16LE(20, 4);
    directory.writeUInt16LE(20, 6);
    directory.writeUInt16LE(8, 10);
    directory.writeUInt32LE(crc, 16);
    directory.writeUInt32LE(compressed.length, 20);
    directory.writeUInt32LE(data.length, 24);
    directory.writeUInt16LE(name.length, 28);
    directory.writeUInt32LE(offset, 42);
    central.push(directory, name);
    offset += header.length + name.length + compressed.length;
  }
  const centralBuffer = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, centralBuffer, end]);
}

describe('MAX ZIP document intelligence', () => {
  it('extracts readable source files and ignores binary entries', () => {
    const archive = makeZip([
      { name: 'project/README.md', content: '# MAX Project\nThis is the project guide.' },
      { name: 'src/main.js', content: 'export const answer = 42;' },
      { name: 'assets/logo.bin', content: '\u0000\u0001\u0002' }
    ]);
    const result = extractDocumentText('project.zip', 'application/zip', archive);
    expect(result.format).toBe('zip');
    expect(result.text).toContain('README.md');
    expect(result.text).toContain('This is the project guide.');
    expect(result.text).toContain('export const answer = 42');
    expect(result.text).not.toContain('logo.bin');
  });

  it('rejects unsafe archive paths', () => {
    const archive = makeZip([{ name: '../outside.txt', content: 'must not escape' }]);
    expect(() => extractDocumentText('unsafe.zip', 'application/zip', archive)).toThrow('Unsafe path');
  });

  it('reports archives without supported readable files', () => {
    const archive = makeZip([{ name: 'assets/logo.bin', content: 'binary' }]);
    expect(() => extractDocumentText('assets.zip', 'application/zip', archive)).toThrow('no supported text');
  });
});
