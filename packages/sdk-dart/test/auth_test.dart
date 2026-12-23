import 'dart:convert';

import 'package:basefyio/basefyio.dart';
import 'package:test/test.dart';

import 'helpers.dart';

void main() {
  group('auth', () {
    test('sign in keeps the session and later calls carry the bearer',
        () async {
      final seen = Seen();
      final bf = client(seen, (req) async {
        if (req.url.path.endsWith('/auth/signin')) {
          return jsonResponse({
            'accessToken': 'at1',
            'refreshToken': 'rt1',
            'expiresIn': 3600,
            'userId': 'u1'
          });
        }
        if (req.url.path.endsWith('/auth/me'))
          return jsonResponse({'id': 'u1'});
        return jsonResponse([]);
      });
      await bf.auth.signIn('a@b.co', 'pw', captchaToken: 'cap');
      expect(jsonDecode(seen.requests[0].body),
          {'email': 'a@b.co', 'password': 'pw', 'captchaToken': 'cap'});
      expect(seen.requests[0].headers.containsKey('Authorization'), isFalse);
      expect((await bf.auth.getUser())['id'], 'u1');
      expect(seen.last.headers['Authorization'], 'Bearer at1');
      expect(bf.auth.session?.userId, 'u1');
      bf.auth.signOut();
      expect(bf.auth.session, isNull);
      await expectLater(bf.auth.getUser(), throwsA(isA<BasefyioException>()));
    });

    test('sign up sends only the optional fields that were given', () async {
      final seen = Seen();
      final bf = client(
          seen,
          (_) async => jsonResponse(
              {'accessToken': 'a', 'refreshToken': 'r', 'expiresIn': 60}));
      await bf.auth.signUp('a@b.co', 'pw', firstName: 'Ada');
      expect(jsonDecode(seen.last.body),
          {'email': 'a@b.co', 'password': 'pw', 'firstName': 'Ada'});
    });

    test('a token about to expire is refreshed before it is used', () async {
      final seen = Seen();
      final bf = client(seen, (req) async {
        if (req.url.path.endsWith('/auth/signin'))
          return jsonResponse(
              {'accessToken': 'at1', 'refreshToken': 'rt1', 'expiresIn': 10});
        if (req.url.path.endsWith('/auth/refresh'))
          return jsonResponse(
              {'accessToken': 'at2', 'refreshToken': 'rt2', 'expiresIn': 3600});
        return jsonResponse([]);
      });
      await bf.auth.signIn('a@b.co', 'pw');
      await bf.from('t').execute();
      expect(seen.requests.map((r) => r.url.path.split('/').last),
          ['signin', 'refresh', 't']);
      expect(seen.last.headers['Authorization'], 'Bearer at2');
    });

    test('a refused refresh ends the session', () async {
      final bf = client(Seen(), (req) async {
        if (req.url.path.endsWith('/auth/signin'))
          return jsonResponse(
              {'accessToken': 'a', 'refreshToken': 'r', 'expiresIn': 3600});
        return jsonResponse({'message': 'invalid'}, 401);
      });
      await bf.auth.signIn('a@b.co', 'pw');
      await expectLater(bf.auth.refresh(), throwsA(isA<BasefyioException>()));
      expect(bf.auth.session, isNull);
    });

    test('a rate limit or an outage does not end the session', () async {
      for (final status in [403, 429, 503]) {
        final bf = client(Seen(), (req) async {
          if (req.url.path.endsWith('/auth/signin'))
            return jsonResponse(
                {'accessToken': 'a', 'refreshToken': 'r', 'expiresIn': 3600});
          return jsonResponse({'message': 'later'}, status);
        });
        await bf.auth.signIn('a@b.co', 'pw');
        await expectLater(bf.auth.refresh(), throwsA(isA<BasefyioException>()));
        expect(bf.auth.session?.accessToken, 'a', reason: '$status');
      }
    });

    test('a refresh that answers after sign-out does not sign back in',
        () async {
      late final BasefyioClient bf;
      bf = client(Seen(), (req) async {
        if (req.url.path.endsWith('/auth/signin'))
          return jsonResponse(
              {'accessToken': 'a', 'refreshToken': 'r', 'expiresIn': 3600});
        bf.auth.signOut();
        return jsonResponse(
            {'accessToken': 'late', 'refreshToken': 'r2', 'expiresIn': 3600});
      });
      await bf.auth.signIn('a@b.co', 'pw');
      await expectLater(bf.auth.refresh(), throwsA(isA<BasefyioException>()));
      expect(bf.auth.session, isNull);
    });

    test('a token set from outside is never refreshed', () async {
      final seen = Seen();
      final bf = client(seen, (_) async => jsonResponse([]));
      bf.auth.setAccessToken('ext');
      await bf.from('t').execute();
      expect(seen.last.headers['Authorization'], 'Bearer ext');
      expect(seen.requests.length, 1);
    });
  });
}
