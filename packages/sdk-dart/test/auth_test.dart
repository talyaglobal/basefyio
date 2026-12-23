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

    test('a token set over a session is not refreshed back to the old user',
        () async {
      final seen = Seen();
      final bf = client(seen, (req) async {
        if (req.url.path.endsWith('/signin')) {
          return jsonResponse(
              {'accessToken': 'a', 'refreshToken': 'r', 'expiresIn': 0});
        }
        return jsonResponse([]);
      });
      await bf.auth.signIn('a@b.co', 'pw');
      bf.auth.setAccessToken('ext');
      await bf.from('t').execute();
      expect(seen.last.headers['Authorization'], 'Bearer ext');
      expect(seen.requests.length, 2);
      expect(bf.auth.session!.refreshToken, isEmpty);
    });

    test('requests made during a refresh share it and use the new token',
        () async {
      final seen = Seen();
      final bf = client(seen, (req) async {
        if (req.url.path.endsWith('/signin')) {
          return jsonResponse(
              {'accessToken': 'old', 'refreshToken': 'r', 'expiresIn': 0});
        }
        if (req.url.path.endsWith('/refresh')) {
          await Future<void>.delayed(const Duration(milliseconds: 20));
          return jsonResponse(
              {'accessToken': 'new', 'refreshToken': 'r2', 'expiresIn': 3600});
        }
        return jsonResponse([]);
      });
      await bf.auth.signIn('a@b.co', 'pw');
      await Future.wait([
        for (var i = 0; i < 3; i++) bf.from('t').execute(),
      ]);
      expect(seen.requests.where((r) => r.url.path.endsWith('/refresh')).length,
          1);
      expect(
          seen.requests
              .where((r) => r.url.path.endsWith('/t'))
              .map((r) => r.headers['Authorization']),
          everyElement('Bearer new'));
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
