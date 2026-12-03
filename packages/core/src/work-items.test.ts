import { describe, expect, it } from 'vitest';
import { classifyWorkItem } from './orders';

describe('classifyWorkItem', () => {
  it('classifies toner parts booked on a call by their colour word', () => {
    expect(classifyWorkItem({ description: 'Olivetti MF3303 / MF4003 Magenta Toner (B1338)', partNumber: 'AAJW350/B1338' })).toEqual({ colour: 'magenta', source: 'item' });
    expect(classifyWorkItem({ description: 'Olivetti MF3303 / MF4003 Yellow Toner (B1339)' })).toEqual({ colour: 'yellow', source: 'item' });
    expect(classifyWorkItem({ description: 'Konica Minolta C3350i/C4050i Cyan Toner' })).toEqual({ colour: 'cyan', source: 'item' });
    expect(classifyWorkItem({ description: 'Katun Black Toner KM C250i/C300i/C360i/C450i/C550i/C650i' })).toEqual({ colour: 'black', source: 'item' });
  });

  it('classifies waste toner as waste', () => {
    expect(classifyWorkItem({ description: 'Olivetti MF3303/MF4003/MF3302/P3302 Waste Toner', partNumber: 'MIN90014' })).toEqual({ colour: 'waste', source: 'item' });
    expect(classifyWorkItem({ description: 'Waste Toner Box C3350i' })).toEqual({ colour: 'waste', source: 'item' });
    expect(classifyWorkItem({ description: 'C3350i Waste Box' })).toEqual({ colour: 'waste', source: 'item' });
  });

  it('never counts drums, imaging units, developer, chips, joints or staples', () => {
    for (const description of [
      'IU Chip MF3303 C,M,Y,K',
      'IUP35Y - Yellow IU C3350i',
      'IUP35K - Black IU C3350i',
      'MF3301 / MF3801 Yellow Imaging Unit',
      'DD Black Drum MF254/304/364/454/554/654',
      'Konica Minolta C250i/300i/360i Black Drum Unit',
      'Konica C450i/550i/650i Black Developing Unit',
      'Black Dev Unit - MF222/282/362/452/552 (A2XN03D)',
      'DV619K Dev.black bizhub C658/558/458',
      'Olivetti MF759 Cyan Drum Chip',
      'MF652/752 Olivetti Yellow IU Chip',
      'Toner Joint',
      'Yellow Staples',
      'C250i Fuser Unit',
    ]) {
      expect(classifyWorkItem({ description }, { deviceIsColour: false }), description).toEqual({ colour: 'unknown', source: 'none' });
    }
  });

  it('applies the mono-device black fallback to a colourless toner part', () => {
    expect(classifyWorkItem({ description: 'Konica Minolta 4700i Toner' }, { deviceIsColour: false })).toEqual({ colour: 'black', source: 'mono-device' });
    expect(classifyWorkItem({ description: 'Konica Minolta 4700i Toner' }, { deviceIsColour: true })).toEqual({ colour: 'unknown', source: 'none' });
    expect(classifyWorkItem({ description: 'Konica Minolta 4700i Toner' })).toEqual({ colour: 'unknown', source: 'none' });
  });

  it('gives up on empty or non-toner text', () => {
    expect(classifyWorkItem({ description: null })).toEqual({ colour: 'unknown', source: 'none' });
    expect(classifyWorkItem({ description: '  ' })).toEqual({ colour: 'unknown', source: 'none' });
    expect(classifyWorkItem({ description: 'Pickup Roller Kit' })).toEqual({ colour: 'unknown', source: 'none' });
    expect(classifyWorkItem({ description: 'Black cable tie' })).toEqual({ colour: 'unknown', source: 'none' });
  });
});
