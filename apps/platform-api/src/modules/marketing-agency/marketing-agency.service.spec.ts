import { MarketingAgencyService } from './marketing-agency.service';
import { ClaudeProvider } from './providers/claude.provider';

const asset = (o: any = {}) => ({ id: 'a1', kind: 'IMAGE', status: 'READY', selected: true, url: 'https://cdn.test/a.jpg', ...o });

function world(over: any = {}, claimed = 1) {
  const campaign = { id: 'c1', brief: 'b', channel: 'instagram', language: 'en', tone: null, caption: 'Hello', hashtags: ['db'], integrationId: 'ch1', imagePrompt: 'a desk', videoPrompt: 'a pan', voiceScript: 'hi', assets: [asset()], ...over };
  const prisma: any = {
    marketingCampaign: {
      findUnique: jest.fn(async () => campaign),
      create: jest.fn(async ({ data }: any) => ({ ...campaign, ...data })),
      update: jest.fn(async ({ data }: any) => ({ ...campaign, ...data })),
      updateMany: jest.fn(async () => ({ count: claimed })),
    },
    marketingAsset: { create: jest.fn(async () => ({ id: 'a9' })), update: jest.fn(), updateMany: jest.fn(), count: jest.fn(async () => 0) },
    $transaction: jest.fn(async (x: any) => Promise.all(x)),
  };
  const claude: any = { writeCampaign: jest.fn(async () => ({ caption: 'New', hashtags: [], imagePrompt: '', videoPrompt: '', voiceScript: '' })) };
  const fal: any = { renderImage: jest.fn(async () => ({ url: 'https://cdn.test/n.jpg', model: 'm' })), renderVideo: jest.fn(async () => ({ url: 'v', model: 'm' })) };
  const pubbler: any = { defaultChannelId: '', importMedia: jest.fn(async (path: string) => ({ id: 'm1', path })), createPost: jest.fn(async () => ({ id: 'post1' })) };
  return { service: new MarketingAgencyService(prisma, {} as any, claude, fal, {} as any, pubbler), prisma, claude, fal, pubbler };
}

describe('publish', () => {
  it('posts the text with the chosen, finished pictures only', async () => {
    const w = world({ assets: [asset(), asset({ id: 'a2', selected: false }), asset({ id: 'a3', status: 'FAILED' }), asset({ id: 'a4', kind: 'AUDIO' })] });
    await expect(w.service.publish('c1', { mode: 'now' })).resolves.toMatchObject({ status: 'PUBLISHED', pubblerPostId: 'post1' });
    expect(w.pubbler.importMedia).toHaveBeenCalledTimes(1);
    expect(w.pubbler.createPost.mock.calls[0][0]).toMatchObject({ integrationId: 'ch1', content: 'Hello\n\n#db', mode: 'now' });
  });

  it('keeps a draft unpublished', async () => {
    await expect(world().service.publish('c1', { mode: 'draft' })).resolves.toMatchObject({ status: 'READY', publishedAt: null });
  });

  it('posts nothing while another publish of the campaign is running', async () => {
    const w = world({}, 0);
    await expect(w.service.publish('c1', { mode: 'now' })).rejects.toMatchObject({ status: 409 });
    expect(w.pubbler.createPost).not.toHaveBeenCalled();
    expect(w.prisma.marketingCampaign.update).not.toHaveBeenCalled();
  });

  it.each([
    [{ mode: 'everywhere' }, {}],
    [undefined, {}],
    [{ mode: 'schedule' }, {}],
    [{ mode: 'schedule', date: 'tomorrow-ish' }, {}],
    [{ mode: 'now' }, { caption: null }],
    [{ mode: 'now' }, { integrationId: null }],
  ])('refuses %j for %j before it touches the campaign', async (input: any, over) => {
    const w = world(over);
    await expect(w.service.publish('c1', input)).rejects.toMatchObject({ status: 400 });
    expect(w.prisma.marketingCampaign.updateMany).not.toHaveBeenCalled();
    expect(w.pubbler.createPost).not.toHaveBeenCalled();
  });

  it('marks the campaign failed when the post is refused', async () => {
    const w = world();
    w.pubbler.createPost.mockRejectedValue(new Error('no'));
    await expect(w.service.publish('c1', { mode: 'now' })).rejects.toThrow('no');
    expect(w.prisma.marketingCampaign.update).toHaveBeenCalledWith({ where: { id: 'c1' }, data: { status: 'FAILED', error: 'no' } });
  });
});

describe('writing and rendering', () => {
  it.each([undefined, '', '  ', 7])('needs a brief, not %j', async (brief: any) => {
    const w = world();
    await expect(w.service.createCampaign('u1', { name: 'n', brief })).rejects.toMatchObject({ status: 400 });
    expect(w.claude.writeCampaign).not.toHaveBeenCalled();
  });

  it('keeps the brief when the writer fails, so it can be tried again', async () => {
    const w = world();
    w.claude.writeCampaign.mockRejectedValue(new Error('busy'));
    await expect(w.service.createCampaign('u1', { name: 'n', brief: 'b' })).rejects.toThrow('busy');
    expect(w.prisma.marketingCampaign.create).toHaveBeenCalledTimes(1);
    expect(w.prisma.marketingCampaign.update).toHaveBeenLastCalledWith({ where: { id: 'c1' }, data: { status: 'FAILED', error: 'busy' } });
  });

  it('pays for no picture without a prompt, and records a failed one', async () => {
    const empty = world({ imagePrompt: null });
    await expect(empty.service.renderImage('c1')).rejects.toMatchObject({ status: 400 });
    expect(empty.fal.renderImage).not.toHaveBeenCalled();

    const w = world();
    w.fal.renderImage.mockRejectedValue(new Error('no credit'));
    await expect(w.service.renderImage('c1')).rejects.toThrow('no credit');
    expect(w.prisma.marketingAsset.update).toHaveBeenCalledWith({ where: { id: 'a9' }, data: { status: 'FAILED', error: 'no credit' } });
  });

  it('uses the frame of the channel', async () => {
    const w = world();
    await w.service.renderImage('c1');
    await w.service.renderVideo('c1');
    expect(w.fal.renderImage).toHaveBeenCalledWith('a desk', '4:5');
    expect(w.fal.renderVideo).toHaveBeenCalledWith('a pan', '9:16');
  });

  it('does not select an asset of another campaign', async () => {
    const w = world();
    await expect(w.service.selectAsset('c1', 'elsewhere')).rejects.toMatchObject({ status: 404 });
    expect(w.prisma.$transaction).not.toHaveBeenCalled();
  });
});

it('tells the writer the right product name', async () => {
  const provider = new ClaudeProvider({ get: () => undefined } as any);
  const create = jest.fn(async (_req: any) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"caption":" Hi ","hashtags":["#a",""]}' }] }));
  Object.assign(provider as any, { client: { messages: { create } } });
  await expect(provider.writeCampaign({ brief: 'b', channel: 'x', language: 'en' })).resolves.toMatchObject({ caption: 'Hi', hashtags: ['a'], voiceScript: '' });
  expect(create.mock.calls[0][0].system).toContain('basefyio');
  expect(create.mock.calls[0][0].system).not.toMatch(/Basefy/);
});
