import 'package:basefyio/basefyio.dart';
import 'package:test/test.dart';

void main() {
  group('client', () {
    test('adds the /api prefix to the base url', () {
      expect(BasefyioClient(url: 'https://a.test', key: 'k').apiUrl,
          'https://a.test/api');
      expect(BasefyioClient(url: 'https://a.test/api/', key: 'k').apiUrl,
          'https://a.test/api');
    });

    test('refuses to start without a key', () {
      expect(() => BasefyioClient(url: 'https://a.test'),
          throwsA(isA<BasefyioException>()));
    });

    test('storage and sql need a project id', () {
      final c = BasefyioClient(url: 'https://a.test', key: 'k');
      expect(() => c.storage, throwsA(isA<BasefyioException>()));
      expect(() => c.sql('select 1'), throwsA(isA<BasefyioException>()));
    });
  });
  test('formatValue renders nulls, bools and dates', () {
    expect(formatValue(null), 'null');
    expect(formatValue(true), 'true');
    expect(formatValue(DateTime.utc(2026, 12, 1, 10)),
        startsWith('2026-12-01T10:00:00'));
  });
}
