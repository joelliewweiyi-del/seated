import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { pickPlace, type GooglePlace } from '../scripts/google-places';

const places = JSON.parse(readFileSync('data/map-places.json', 'utf8')) as Record<string, { lat: number; lng: number; area: string }>;

function metres(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const r = Math.PI / 180;
  const x = (b.lng - a.lng) * r * Math.cos(((a.lat + b.lat) / 2) * r);
  return 6371000 * Math.hypot(x, (b.lat - a.lat) * r);
}

// Google Maps audit of 21 Dec 2026: five pins were 150 m to 2 km off. Each reference below is the address point in
// PDOK (BAG), a source the audit did not use, except Scheepskameel's building on the Marineterrein, which PDOK puts
// in the terrain's middle.
describe('data/map-places.json after the Google Maps audit', () => {
  const at: Array<[string, string, { lat: number; lng: number }]> = [
    ['kamer-bar', 'Westerstraat 266', { lat: 52.377889, lng: 4.879685 }],
    ['nnea', 'Bilderdijkstraat 92', { lat: 52.369427, lng: 4.870385 }],
    ['hotel-de-goudfazant', 'Aambeeldstraat 30', { lat: 52.383721, lng: 4.930144 }],
    ['september', 'Baffinstraat 1', { lat: 52.368915, lng: 4.85421 }],
    ['christiaan-smit', 'Prinsenstraat 20', { lat: 52.37792, lng: 4.88691 }],
  ];
  it.each(at)('%s stands at %s', (id, _address, ref) => {
    expect(metres(places[id]!, ref)).toBeLessThan(15);
  });

  it('Scheepskameel stands at its building, not at the middle of the Marineterrein', () => {
    expect(metres(places.scheepskameel!, { lat: 52.375575, lng: 4.91436 })).toBeLessThan(15);
    expect(metres(places.scheepskameel!, { lat: 52.371804, lng: 4.916275 })).toBeGreaterThan(400); // PDOK Kattenburgerstraat 5
  });

  it('Vuurtoreneiland stands on the island, not in the IJmeer to the north', () => {
    expect(metres(places.vuurtoreneiland!, { lat: 52.372536, lng: 5.013822 })).toBeLessThan(15);
    expect(places.vuurtoreneiland!.area).toBe('IJmeer');
  });

  it('nNea is in Oud-West, no longer at its old Martelaarsgracht address', () => {
    expect(places.nnea!.area).toBe('Da Costabuurt');
    expect(places['kamer-bar']!.area).toBe('Jordaan');
    expect(places.september!.area).toBe('De Baarsjes'); // PDOK says "Hoofdweg e.o."; AREA in map-places.ts
  });
});

// A future run with Google on must never put a restaurant on another business.
describe('pickPlace', () => {
  const near = { latitude: 52.37, longitude: 4.89 };
  const place = (name: string, extra: Partial<GooglePlace> = {}): GooglePlace => ({
    displayName: { text: name },
    formattedAddress: 'Somestraat 1, 1015 AA Amsterdam, Netherlands',
    location: near,
    ...extra,
  });

  it('takes the restaurant by name, without words like Restaurant or accents', () => {
    expect(pickPlace({ name: 'Flore' }, [place('Restaurant Flore')])).not.toBeNull();
    expect(pickPlace({ name: 'Café de Klepel' }, [place('Klepel')])).not.toBeNull();
    expect(pickPlace({ name: 'Élan' }, [place('Elan')])).not.toBeNull();
  });

  it('takes a listing with more or other words only when the website is the same', () => {
    const pizza = place('nNea Pizza', { websiteUri: 'https://www.nneapizza.com/' });
    expect(pickPlace({ name: 'nNea', website: 'https://www.nneapizza.com/' }, [pizza])).toBe(pizza);
    expect(pickPlace({ name: 'nNea' }, [pizza])).toBeNull();
    const brothers = place('Brothers Hartering', { websiteUri: 'https://www.hartering.nl/en' });
    expect(pickPlace({ name: 'Gebr. Hartering', website: 'https://hartering.nl' }, [brothers])).toBe(brothers);
    expect(pickPlace({ name: 'Gebr. Hartering', website: 'https://other.nl' }, [brothers])).toBeNull();
  });

  it('skips another business whose name only starts the same', () => {
    expect(pickPlace({ name: 'BAK' }, [place('Bakkerij Vlaamsch Broodhuys')])).toBeNull();
    expect(pickPlace({ name: 'Kamer' }, [place('Kamer 401 Hotel Suites')])).toBeNull();
  });

  it('skips a closed listing and a place outside Amsterdam, then takes the next one', () => {
    const good = place('Meneer de Wit heeft Honger');
    const closed = place('Meneer de Wit heeft Honger', { businessStatus: 'CLOSED_PERMANENTLY' });
    const far = place('Meneer de Wit heeft Honger', { formattedAddress: 'Dorpsstraat 1, Haarlem', location: { latitude: 52.38, longitude: 4.64 } });
    expect(pickPlace({ name: 'Meneer de Wit Heeft Honger' }, [closed, far, good])).toBe(good);
    expect(pickPlace({ name: 'Meneer de Wit Heeft Honger' }, [closed, far])).toBeNull();
  });

  it('takes the listing with the name before another on the same website', () => {
    const hotel = place('Hotel Okura Amsterdam', { websiteUri: 'https://www.okura.nl/' });
    const yamazato = place('Yamazato', { websiteUri: 'https://www.okura.nl/yamazato', location: { latitude: 52.351, longitude: 4.894 } });
    expect(pickPlace({ name: 'Yamazato', website: 'https://www.okura.nl/' }, [hotel, yamazato])).toBe(yamazato);
    expect(pickPlace({ name: 'Serre', website: 'https://www.okura.nl/' }, [hotel])).toBe(hotel); // no name hit: the site
  });

  it('needs the same words, not the same count of a repeated word', () => {
    expect(pickPlace({ name: 'Mama Mama Kitchen' }, [place('Mama Kitchen Kitchen')])).toBeNull();
  });

  it('skips a listing whose name is only generic words', () => {
    expect(pickPlace({ name: 'Café Restaurant Amsterdam' }, [place('Restaurant Amsterdam')])).toBeNull();
  });
});
