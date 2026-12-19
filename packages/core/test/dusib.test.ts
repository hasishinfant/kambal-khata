import { describe, expect, it } from 'vitest';
import { parseDusibHtml, toShelterItem } from '../src';

// Synthetic page with the same structure as the DUSIB report, including the hidden contact
// popup (made-up names and numbers) that the parser must drop.
const cell = (v: string) => `<td><span style="cursor:pointer" title="Reported by X">${v}</span></td>`;
const row = (sno: number, code: string, name: string, cap: number, vals: string[]) => `
<tr style="background:#EEFFFF"><td style="color:#ababab">${sno}</td><td style="color:#ff0000; font-weight:bold">${code}</td>
<td style="text-align:left;"> &nbsp; <a href="#" onclick="return spop(${sno})">${name}</a> &nbsp; <span></span>
<div id="sp${sno}" style="display:none"><div><input type="button" value="Close" /></div> <br />${name} <br />NS Code : &nbsp; ${code} &nbsp; &nbsp; Group : &nbsp; Cluster-${sno}<table width="100%" border="1"> <tr><th>&nbsp;</th><th>Name</th><th>Contact Person</th><th>Contact No.</th></tr>
<tr><td>HRC</td><td>Agency X</td><td>Sh. Example Person</td><td>9999900000</td></tr></table><div><a href="ns-detail.php?nsid=${sno}">View more details</a> &nbsp; </div> </div> </td>
<td>${cap}</td>${vals.map(cell).join('')}</tr>`;

function page(rows: string[]) {
  const dates = ['12', '13', '14', '15', '16', '17', '18'].map((d) => `<td colspan="2">${d}/12/2026</td>`).join('');
  return `<html><body><div>Updated on <b>Sat, 19 Dec, 2026 at 07:00:29 pm</b></div>
<table><tr><td rowspan="2">S.No.</td><td>NS Code</td><td>Location</td><td>Capacity</td>${dates}</tr>
<tr style="background:#222222; color:#FFFFFF; font-size:14px;"><td colspan="18">RCC BUILDING</td></tr>
${rows.join('\n')}
</table></body></html>`;
}

const vals = (night: string) => ['40', '66', '45', '68', '42', '67', '45', '66', '45', '67', '35', night, 'NA', 'NA'];

describe('I1 DUSIB parser', () => {
  const rows = Array.from({ length: 60 }, (_, i) =>
    row(i + 1, String(i + 1).padStart(3, '0'), i === 10 ? 'Fatehpuri Old Delhi Railway Station' : `Shelter ${i + 1}`, 150, vals(String(60 + i))),
  );
  const snap = parseDusibHtml(page(rows), '2026-12-19T14:00:00.000Z');

  it('reads dates, codes, capacity and 7 nights', () => {
    expect(snap.dates).toEqual(['2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18']);
    expect(snap.sourceUpdatedAt).toBe('2026-12-19T19:00:29+05:30');
    expect(snap.shelters).toHaveLength(60);
    const s = snap.shelters[0]!;
    expect(s).toMatchObject({ nsCode: '001', name: 'Shelter 1', type: 'RCC building', cluster: 'Cluster-1', capacity: 150 });
    expect(s.nights[5]).toEqual({ date: '2026-12-17', day: 35, night: 60 });
    expect(s.nights[6]).toEqual({ date: '2026-12-18', day: null, night: null });
  });

  it('drops contact names and phone numbers (UI9)', () => {
    const json = JSON.stringify(snap);
    expect(json).not.toContain('9999900000');
    expect(json).not.toContain('Example Person');
    expect(json).not.toMatch(/\d{10}/);
  });

  it('builds a shelter item with the latest night and approximate location', () => {
    const item = toShelterItem(snap.shelters[10]!, snap);
    expect(item.lastNightOcc).toBe(70);
    expect(item.lastNightDate).toBe('2026-12-17');
    expect(item.geoLabel).toBe('Fatehpuri');
    expect(item.zone).toBe('central');
    expect(item.PK).toBe('SHELTER#011');
  });

  it('rejects a page whose format changed (F3: keep last good snapshot)', () => {
    expect(() => parseDusibHtml('<html>maintenance</html>')).toThrow(/format changed/);
  });
});
