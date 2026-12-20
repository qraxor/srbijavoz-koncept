import {
  BG_VOZ_TIMETABLE_VALID_FROM,
  BG_VOZ_TIMETABLE_VALID_TO,
  bgVozNetworkPath,
  bgVozPathBetween,
  filterExpiredTimetableTrips,
  filterTrips,
  generate,
  getPublishedBgRuns,
  getPublishedTimetableInfo,
  isCompatiblePublishedTimetableReplacement,
  isCurrentTimetableStation,
  isPublishedBgRunDay,
  isPublishedBgTimetableValid,
  isTrustedOfficialTimetableSource,
  nearestStation,
  norm,
  scheduledServiceHours,
  setPublishedTimetable,
  serviceDateKey,
  stationClosedNow,
  STATIONS,
  tripFromId,
  type PublishedTimetable,
} from './data';
import bundledPublishedTimetable from './bgvoz-2026-2027-timetable.json';

describe('mock timetable helpers', () => {
  it('returns the official 2026/2027 timetable and never fills an unknown route with invented times', () => {
    const verified = generate('batajnica', 'ovca', 0, new Date('2026-12-14T12:00:00'));
    expect(verified).toEqual(generate('batajnica', 'ovca', 0, new Date('2026-12-14T12:00:00')));
    expect(verified).toHaveLength(22);
    expect(verified.every((trip) => trip.publishedSchedule && trip.stops.length >= 2)).toBe(true);
    expect(generate('beograd', 'novisad', 0, new Date('2026-12-14T12:00:00'))).toEqual([]);
  });

  it('switches between the archived timetable and official PDF timetable on their exact validity boundary', () => {
    const legacy = getPublishedTimetableInfo('2026-12-12');
    const official = getPublishedTimetableInfo('2026-12-13');
    expect(legacy).toMatchObject({
      version: '2025/2026 BG:VOZ · previous official timetable',
      validFrom: '2026-09-09',
      validTo: '2026-12-12',
      provisional: false,
      previous: true,
    });
    expect(official).toMatchObject({
      version: '2026/2027 BG:VOZ · official PDF timetable',
      validFrom: '2026-12-13',
      validTo: '2027-12-11',
      provisional: false,
      previous: false,
    });
    expect(getPublishedBgRuns('2026-12-12')).toHaveLength(104);
    expect(getPublishedBgRuns('2026-12-13')).toHaveLength(102);
    expect(isPublishedBgTimetableValid(0, new Date('2026-12-12T12:00:00'))).toBe(true);
    expect(isPublishedBgTimetableValid(0, new Date('2026-12-13T12:00:00'))).toBe(true);
    const saturdayServices = generate('batajnica', 'ovca', 0, new Date('2026-12-12T05:00:00'));
    expect(saturdayServices).toHaveLength(15);
    expect(saturdayServices[0]).toMatchObject({ number: 8001, depart: 360, arrive: 408 });
    expect(saturdayServices.some((trip) => trip.number === 8003)).toBe(false);
    expect(scheduledServiceHours(8001, '2026-12-12')).toEqual([6]);
    expect(scheduledServiceHours(8003, '2026-12-12')).toEqual([]);
  });

  it('keeps PDF-unshaded train 8036 daily on Sundays, weekends and holidays', () => {
    const sunday = generate('ovca', 'batajnica', 0, new Date('2026-12-13T12:00:00'));
    const saturday = generate('ovca', 'batajnica', 0, new Date('2027-12-11T12:00:00'));
    const holiday = generate('ovca', 'batajnica', 0, new Date('2027-01-01T12:00:00'));
    const monday = generate('ovca', 'batajnica', 0, new Date('2026-12-14T12:00:00'));
    expect(sunday).toHaveLength(13);
    expect(sunday.find((trip) => trip.number === 8036)).toMatchObject({ depart: 1032, arrive: 1078, publishedSchedule: true });
    expect(saturday.some((trip) => trip.number === 8036)).toBe(true);
    expect(holiday.some((trip) => trip.number === 8036)).toBe(true);
    expect(monday).toHaveLength(21);
    expect(sunday.some((trip) => trip.number === 8000)).toBe(false);
    expect(holiday.some((trip) => trip.number === 8000)).toBe(false);
    expect(monday.some((trip) => trip.number === 8000)).toBe(true);
  });

  it('stores only stop times published in the official PDF without invented dwell times', () => {
    const runs = getPublishedBgRuns('2026-12-13');
    const stop = (number: number, stationId: string) => runs.find((run) => run.number === number)?.stops.find((item) => item.stationId === stationId);
    expect(runs).toHaveLength(102);
    expect(runs.filter((run) => /provisional/i.test(run.officialNote ?? ''))).toEqual([]);
    expect(runs.filter((run) => 'officialTrainId' in run)).toEqual([]);
    const restricted = runs.filter((run) => 'officialNote' in run);
    expect(restricted).toHaveLength(25);
    expect(restricted.every((run) => run.weekdays?.join(',') === '1,2,3,4,5')).toBe(true);
    expect(restricted.every((run) => run.noServiceDates?.length === 11)).toBe(true);
    expect(runs.filter((run) => !('officialNote' in run))).toHaveLength(77);
    expect(runs.filter((run) => !('officialNote' in run)).every((run) => run.weekdays?.join(',') === '0,1,2,3,4,5,6')).toBe(true);
    expect(stop(8001, 'vukovspomenik')).toEqual({ stationId: 'vukovspomenik', time: 373 });
    expect(stop(8001, 'beograd')).toEqual({ stationId: 'beograd', time: 365, departureTime: 366 });
    expect(stop(7100, 'resnik')).toEqual({ stationId: 'resnik', time: 384, departureTime: 386 });
    expect(stop(7102, 'resnik')).toEqual({ stationId: 'resnik', time: 400 });
    expect(stop(8034, 'beograd')).toEqual({ stationId: 'beograd', time: 1025 });
    expect(stop(8042, 'beograd')).toEqual({ stationId: 'beograd', time: 1176 });
    expect(runs.reduce((total, run) => total + run.stops.filter((item) => item.departureTime !== undefined).length, 0)).toBe(59);
  });

  it('accepts only stations from the active bundle when restoring the timetable tab', () => {
    expect(isCurrentTimetableStation('beograd')).toBe(true);
    expect(isCurrentTimetableStation('ovca')).toBe(true);
    expect(isCurrentTimetableStation('novisad')).toBe(false);
    expect(isCurrentTimetableStation('')).toBe(false);
    expect(isCurrentTimetableStation('unknown-station')).toBe(false);
    const activeStations = new Set(getPublishedBgRuns('2026-12-13').flatMap((run) => run.stops.map((stop) => stop.stationId)));
    expect([...activeStations].every((stationId) => isCurrentTimetableStation(stationId))).toBe(true);
  });

  it('normalizes Serbian diacritics for station search', () => {
    expect(norm('Niš')).toBe(norm('nis'));
    expect(norm('Inđija')).toBe(norm('indjija'));
    expect(STATIONS.filter((station) => norm(station.name).includes(norm('indj'))).map((station) => station.id)).toContain('indjija');
  });

  it('filters and sorts published BG:VOZ trains by type and duration', () => {
    const trips = generate('batajnica', 'ovca', 0, new Date('2026-12-14T12:00:00'));
    const results = filterTrips(trips, { types: ['BG:VOZ'], statuses: [], sort: 'duration' });
    expect(results.every((trip) => trip.type === 'BG:VOZ' && trip.publishedSchedule)).toBe(true);
    expect(results.map((trip) => trip.duration)).toEqual([...results].map((trip) => trip.duration).sort((a, b) => a - b));
    expect(filterTrips(trips, { types: ['Soko'], statuses: [], sort: 'time' })).toEqual([]);
  });

  it('picks the closest station to an explicit location', () => {
    const beograd = STATIONS.find((station) => station.id === 'beograd');
    expect(beograd).toBeDefined();
    if (beograd) expect(nearestStation(beograd.lat, beograd.lng).id).toBe('beograd');
  });

  it('distinguishes Kneževac from Rakovica using verified station coordinates', () => {
    // A point next to the Kneževac halt must not resolve to Rakovica ~1.8 km north.
    expect(nearestStation(44.7306, 20.4322).id).toBe('knezevac');
    expect(nearestStation(44.7468, 20.4451).id).toBe('rakovica');
    expect(nearestStation(44.7285, 20.4335).id).toBe('knezevac');
  });

  it('uses the official 2026/2027 PDF stop sequence and times', () => {
    const path = bgVozPathBetween('batajnica', 'ovca');
    expect(path?.[0]).toBe('batajnica');
    expect(path?.at(-1)).toBe('ovca');
    expect(path).toContain('kamendin');
    expect(path).toContain('tosinbunar');
    expect(path).toContain('vukovspomenik');
    expect(path).toContain('krnjaca');
    const monday = new Date('2026-12-14T12:00:00');
    const trips = generate('batajnica', 'ovca', 0, monday);
    expect(trips.every((trip) => trip.type === 'BG:VOZ')).toBe(true);
    expect(trips).toHaveLength(22);
    expect(trips[0]).toMatchObject({ number: 8001, depart: 339, arrive: 388, status: 'scheduled', publishedSchedule: true });
    expect(trips[0]?.stops.map((stop) => stop.station.id)).toEqual(path?.filter((id) => id !== 'novibeograd'));
    expect(trips[0]?.stops.find((stop) => stop.station.id === 'vukovspomenik')?.time).toBe(373);
    expect(isPublishedBgTimetableValid(0, monday)).toBe(true);
    expect(isPublishedBgTimetableValid(0, new Date('2026-12-12T12:00:00'))).toBe(true); // The archived 2025/2026 bundle remains valid through this final day.
    expect(isPublishedBgTimetableValid(0, new Date('2027-12-12T12:00:00'))).toBe(false);
    expect(generate('batajnica', 'ovca', 0, new Date('2026-12-13T12:00:00'))).toHaveLength(15);
    const citySegment = generate('beograd', 'ovca', 0, monday)[0];
    expect(citySegment).toMatchObject({ number: 8001, depart: 366, arrive: 388, publishedSchedule: true, status: 'scheduled' });
    const reverseSegment = generate('ovca', 'beograd', 0, monday)[0];
    expect(reverseSegment).toMatchObject({ number: 8000, depart: 342, arrive: 365, publishedSchedule: true });
    const southbound = generate('ovca', 'lazarevac', 0, monday);
    expect(southbound.find((trip) => trip.number === 7103)).toMatchObject({ depart: 325, arrive: 440, publishedSchedule: true });
  });

  it('keeps the final 2026/2027 timetable date valid and expires the following day', () => {
    const Friday = new Date(2027, 11, 10, 12);
    const finalInstant = new Date(2027, 11, 11, 23, 59, 59, 999);
    const firstExpiredInstant = new Date(2027, 11, 12, 0, 0, 0, 0);
    const cachedRows = [{ number: 8001 }];

    expect(serviceDateKey(1, Friday)).toBe('2027-12-11');
    expect(serviceDateKey(2, Friday)).toBe('2027-12-12');
    expect(isPublishedBgTimetableValid(0, finalInstant)).toBe(true);
    expect(isPublishedBgTimetableValid(1, Friday)).toBe(true);
    expect(isPublishedBgTimetableValid(2, Friday)).toBe(false);
    expect(isPublishedBgTimetableValid(0, firstExpiredInstant)).toBe(false);
    expect(generate('batajnica', 'ovca', 0, new Date(2027, 11, 10, 8))).toHaveLength(22);
    expect(generate('batajnica', 'ovca', 1, Friday)).toHaveLength(15); // Final Saturday: unrestricted services remain.
    expect(generate('batajnica', 'ovca', 2, Friday)).toEqual([]);
    expect(filterExpiredTimetableTrips(cachedRows, 0, finalInstant)).toBe(cachedRows);
    expect(filterExpiredTimetableTrips(cachedRows, 2, Friday)).toEqual([]);
    expect(tripFromId('batajnica~ovca~0~bg8001', firstExpiredInstant)).toBeUndefined();
  });

  it('marks Novi Beograd closed during the published closure and open after it', () => {
    const station = STATIONS.find((item) => item.id === 'novibeograd');
    expect(station).toBeDefined();
    if (station) {
      expect(stationClosedNow(station, new Date('2026-12-09T12:00:00'))).toBe(true);
      expect(stationClosedNow(station, new Date('2027-01-01T00:00:00'))).toBe(false);
    }
  });

  it('uses official 2026/2027 times for the Lazarevac–Resnik–Ovča corridor', () => {
    const day = new Date('2026-12-14T12:00:00');
    const fullRoute = generate('lazarevac', 'ovca', 0, day);
    expect(fullRoute.find((trip) => trip.number === 7100)).toMatchObject({ depart: 340, arrive: 427, publishedSchedule: true });
    expect(fullRoute.find((trip) => trip.number === 7100)?.stops.find((stop) => stop.station.id === 'resnik')).toMatchObject({ time: 384, departureTime: 386 });
    expect(generate('resnik', 'ovca', 0, day).find((trip) => trip.number === 7100)?.depart).toBe(386);
    expect(generate('beograd', 'lazarevac', 0, day).find((trip) => trip.number === 7101)).toMatchObject({ depart: 260, arrive: 322 });
    expect(tripFromId('lazarevac~ovca~0~bg7100', day)?.number).toBe(7100);
  });

  it('applies official per-run weekdays and date exceptions on the Kneževac–Vukov segment', () => {
    const tripsFor = (train: number, date: string) => generate('knezevac', 'vukovspomenik', 0, new Date(`${date}T08:00:00`)).find((trip) => trip.number === train);
    expect(tripsFor(7102, '2026-12-13')).toMatchObject({ depart: 405, arrive: 421 }); // No restriction note: Sunday service.
    expect(tripsFor(8303, '2026-12-13')).toMatchObject({ depart: 443, arrive: 460 });
    expect(tripsFor(8317, '2026-12-14')).toMatchObject({ depart: 775, arrive: 791 });
    expect(tripsFor(8325, '2026-12-14')).toMatchObject({ depart: 920, arrive: 936 });
    expect(tripsFor(8321, '2027-12-10')).toMatchObject({ depart: 855, arrive: 871 });
    expect(tripsFor(8321, '2027-12-11')).toBeUndefined(); // Explicit note overrules the anomalous final-day board.
    expect(tripsFor(8321, '2027-11-11')).toBeUndefined(); // Listed holiday exception.
  });

  it('publishes the official non-operation note and applies it only to restricted runs', () => {
    const findBatajnicaTrain = (train: number, date: string) => generate('batajnica', 'ovca', 0, new Date(`${date}T08:00:00`)).find((trip) => trip.number === train);
    expect(findBatajnicaTrain(8003, '2026-12-14')).toMatchObject({ depart: 372, arrive: 421, officialNote: expect.stringContaining('Ne saob.') });
    expect(findBatajnicaTrain(8003, '2026-12-13')).toBeUndefined();
    expect(findBatajnicaTrain(8003, '2027-01-01')).toBeUndefined();
    expect(findBatajnicaTrain(8003, '2027-12-11')).toBeUndefined();
    expect(findBatajnicaTrain(8001, '2027-01-01')).toMatchObject({ number: 8001 }); // No global holiday shutdown.
    expect(findBatajnicaTrain(8001, '2027-12-11')).toMatchObject({ number: 8001 });
  });

  it('uses scheduled departure-hour buckets only on each run’s operating dates', () => {
    expect(scheduledServiceHours(8003, '2026-12-14')).toEqual([6, 7]);
    expect(scheduledServiceHours(8003, '2026-12-13')).toEqual([]);
    expect(scheduledServiceHours(8003, '2027-01-01')).toEqual([]);
    expect(scheduledServiceHours(8003, '2027-12-11')).toEqual([]);
    expect(scheduledServiceHours(8001, '2027-01-01')).toEqual([5, 6]);
    expect(scheduledServiceHours(9999, '2026-12-14')).toEqual([]);
  });

  it('keeps unnoted services on weekends and holidays while excluding restricted runs', () => {
    const weekend = generate('batajnica', 'ovca', 0, new Date('2026-12-19T08:00:00'));
    const holiday = generate('batajnica', 'ovca', 0, new Date('2027-11-11T08:00:00'));
    expect(weekend).toHaveLength(15);
    expect(holiday).toHaveLength(15);
    expect(weekend.some((trip) => trip.number === 8003)).toBe(false);
    expect(holiday.some((trip) => trip.number === 8003)).toBe(false);
    expect(weekend.some((trip) => trip.number === 8001)).toBe(true);
    expect(holiday.some((trip) => trip.number === 8001)).toBe(true);
  });

  it('keeps explicit Sunday exceptions distinct from legacy weekday-only runs', () => {
    const sunday = new Date(2026, 11, 6, 12);
    const saturday = new Date(2026, 11, 5, 12);
    const monday = new Date(2026, 11, 7, 12);
    expect(isPublishedBgRunDay({ number: 9999, group: 'test', weekdays: [0], stops: [] }, sunday)).toBe(true);
    expect(isPublishedBgRunDay({ number: 9999, group: 'test', weekdays: [1, 2, 3, 4, 5], stops: [] }, sunday)).toBe(false);
    expect(isPublishedBgRunDay({ number: 9999, group: 'legacy', stops: [] }, saturday)).toBe(false);
    expect(isPublishedBgRunDay({ number: 9999, group: 'legacy', stops: [] }, monday)).toBe(true);
  });

  it('only accepts offline timetable replacements that preserve the date-based bundle boundary', () => {
    expect(isCompatiblePublishedTimetableReplacement('2026-12-13', '2027-12-11')).toBe(true);
    expect(isCompatiblePublishedTimetableReplacement('2026-12-13', '2027-12-12')).toBe(true);
    expect(isCompatiblePublishedTimetableReplacement('2026-12-12', '2027-12-12')).toBe(false); // Would shadow the archived 12 December service.
    expect(isCompatiblePublishedTimetableReplacement('2026-12-14', '2027-12-12')).toBe(false); // Would erase the first day of the active bundle.
    expect(isCompatiblePublishedTimetableReplacement('2026-12-13', '2027-12-10')).toBe(false); // Would shorten the active range.
    expect(isCompatiblePublishedTimetableReplacement('2026-02-30', '2027-12-12')).toBe(false);
  });

  it('accepts only trusted updates beyond the bundled official timetable', () => {
    const untrustedUpdate = {
      ...bundledPublishedTimetable,
      version: '2027/2028 BG:VOZ sample',
      validTo: '2027-12-12',
      sourceUrl: 'https://srbijavoz.rs.example.invalid/new-timetable',
    } as PublishedTimetable;
    expect(isTrustedOfficialTimetableSource('https://w3.srbvoz.rs/redvoznje/info/sr')).toBe(true);
    expect(isTrustedOfficialTimetableSource('http://w3.srbvoz.rs/redvoznje/info/sr')).toBe(false);
    expect(isTrustedOfficialTimetableSource('https://www.srbvoz.rs/wp-content/redvoznje/rv_bg_voza_za_2025.pdf')).toBe(true);
    expect(isTrustedOfficialTimetableSource('https://srbvoz.rs/wp-content/redvoznje/rv_bg_voza_za_2025.pdf')).toBe(true);
    expect(isTrustedOfficialTimetableSource('http://www.srbvoz.rs/wp-content/redvoznje/rv_bg_voza_za_2025.pdf')).toBe(false);
    expect(isTrustedOfficialTimetableSource('https://srbijavoz.rs.example.invalid/new-timetable')).toBe(false);
    expect(setPublishedTimetable(untrustedUpdate)).toBe(false);
    expect(BG_VOZ_TIMETABLE_VALID_FROM).toBe('2026-12-13');
    expect(BG_VOZ_TIMETABLE_VALID_TO).toBe('2027-12-11');
    expect(generate('batajnica', 'ovca', 0, new Date(2026, 11, 13, 12))).toHaveLength(15);
  });

  it('does not invent times for BG:VOZ map branches absent from the PDF', () => {
    expect(generate('rakovica', 'mladenovac', 0, new Date('2026-12-10T08:00:00'))).toEqual([]);
  });

  it('finds a connected highlighted path between branches of the map', () => {
    expect(bgVozNetworkPath('batajnica', 'lazarevac')).toEqual(expect.arrayContaining(['batajnica', 'beograd', 'resnik', 'lazarevac']));
    expect(bgVozNetworkPath('batajnica', 'batajnica')).toEqual(['batajnica']);
    expect(bgVozNetworkPath('batajnica', 'nis')).toBeUndefined();
  });
});
