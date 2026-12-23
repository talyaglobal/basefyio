import { BadRequestException } from '@nestjs/common';
import { TeamsController } from './teams.controller';

/**
 * #562: POST /api/teams/:id/invites with {"email": ...} (and {"email", "role": "MEMBER"}) answered
 * 500: the route reads `usernameOrEmail`, so the service got undefined and failed on `.trim()`.
 */

function build() {
  const teamsService = {
    sendInvite: jest.fn(async (_team: string, _user: string, usernameOrEmail: string) => ({
      message: `Invite sent to ${usernameOrEmail.trim()}`,
    })),
  };
  const observability = { captureRootAction: jest.fn(async () => undefined) };
  const ctrl = new TeamsController(teamsService as any, observability as any);
  const send = (body: unknown) => ctrl.sendInvite({ traceId: 't' } as any, 'team1', body as any, { sub: 'owner1' } as any);
  return { ctrl, teamsService, observability, send };
}

describe('POST /teams/:id/invites body (#562)', () => {
  it.each([
    [{ usernameOrEmail: 'ada@example.com' }],
    [{ email: 'ada@example.com' }],
    [{ email: 'ada@example.com', role: 'MEMBER' }],
    [{ usernameOrEmail: ' ada@example.com ', role: 'member' }],
    [{ usernameOrEmail: 'ada@example.com', email: 'ada@example.com' }],
  ])('invites the address from %j', async (body) => {
    const { send, teamsService } = build();
    await expect(send(body)).resolves.toEqual({ message: 'Invite sent to ada@example.com' });
    expect(teamsService.sendInvite).toHaveBeenCalledWith('team1', 'owner1', 'ada@example.com', null);
  });

  it.each([
    [undefined, /JSON object/],
    [{}, /"usernameOrEmail".*required/],
    [{ role: 'MEMBER' }, /"usernameOrEmail".*required/],
    [{ email: '' }, /non-empty string/],
    [{ email: 42 }, /non-empty string/],
    [{ email: 'ada@example.com', role: 'ADMIN' }, /always join as MEMBER/],
    [{ email: 'ada@example.com', role: 'OWNER' }, /always join as MEMBER/],
    [{ email: 'ada@example.com', role: 'VIEWER' }, /OWNER, ADMIN and MEMBER/],
    [{ email: 'ada@example.com', teamRole: 'MEMBER' }, /Unknown field "teamRole"/],
    [{ usernameOrEmail: 'a@example.com', email: 'b@example.com' }, /not two different addresses/],
  ])('answers 400 for %j without inviting or auditing', async (body, message) => {
    const { send, teamsService, observability } = build();
    const p = send(body);
    await expect(p).rejects.toBeInstanceOf(BadRequestException);
    await expect(p).rejects.toThrow(message);
    expect(teamsService.sendInvite).not.toHaveBeenCalled();
    expect(observability.captureRootAction).not.toHaveBeenCalled();
  });
});

describe('the language of the invitation mail', () => {
  it('is optional and passed on', async () => {
    const { send, teamsService } = build();
    await send({ email: 'ada@example.com', locale: 'pt-BR' });
    expect(teamsService.sendInvite).toHaveBeenLastCalledWith('team1', 'owner1', 'ada@example.com', 'pt-BR');
    await send({ email: 'ada@example.com', locale: null });
    expect(teamsService.sendInvite).toHaveBeenLastCalledWith('team1', 'owner1', 'ada@example.com', null);
  });

  it.each(['xx', 'en-XA', 7, {}])('answers 400 for %j', async (locale) => {
    const { send, teamsService } = build();
    await expect(send({ email: 'ada@example.com', locale })).rejects.toMatchObject({ status: 400, response: { code: 'INVALID_LOCALE' } });
    expect(teamsService.sendInvite).not.toHaveBeenCalled();
  });
});
