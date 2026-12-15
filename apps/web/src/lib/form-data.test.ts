import { describe, expect, it } from 'vitest';
import { formText, formTextOrNull } from './form-data';

describe('posted text fields', () => {
  const fd = new FormData();
  fd.set('name', '  Acme  ');
  fd.set('blank', '   ');
  fd.set('file', new Blob(['x']));

  it('trims', () => {
    expect(formText(fd, 'name')).toBe('Acme');
    expect(formTextOrNull(fd, 'name')).toBe('Acme');
  });
  it('tells a blank field from a missing one only in the null form', () => {
    expect(formText(fd, 'blank')).toBe('');
    expect(formTextOrNull(fd, 'blank')).toBe('');
    expect(formText(fd, 'missing')).toBe('');
    expect(formTextOrNull(fd, 'missing')).toBeNull();
  });
  it('treats a file as missing', () => {
    expect(formText(fd, 'file')).toBe('');
    expect(formTextOrNull(fd, 'file')).toBeNull();
  });
});
