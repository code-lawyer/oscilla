import { randomInt, randomUUID } from 'node:crypto';

// Fixed editorial specimens. Never discover device rooms through this public path.
const beacon = [
  ['灯熄灭的那一刻', '灯塔每十二秒转过一圈。站在岸上，我总觉得是光在一次次回来。\n\n今晚我把手伸到灯前，手的影子扫过海面。原来在船上看见的每一次熄灭，也可能是有谁经过了那束光。\n\n如果你在另一端，愿不愿意记下那一刻？'],
  ['给下一位值夜人', '上一位值夜人说，把两次亮光之间发生的事记下来。\n\n第一次，海鸟把头埋进翅膀。第二次，收音机里有人报出另一个时区的时间。第三次，我等着第四次，所以什么都没看见。'],
];
const tide = [
  ['退潮留下的地图', '水退到第三块石头后面，露出一小片弯曲的沙纹。每一条都记录了水曾经推到哪里。\n\n我照着它们画了一张地图。潮水回来时，地图有了第一处错误。'],
  ['一枚贝壳的两面', '朝上的一面被太阳晒成灰白色，朝下的一面还保留着细小的紫色条纹。\n\n两位来访者先后描述了它。他们写下了截然不同的颜色，直到第三个人想起将贝壳翻过来。'],
];
const echo = [
  ['雾中的第二声', '有人在浓雾里叫了一声。过了一会儿，礁石把最后一个音节送了回来。\n\n第二天我站到了礁石那边，听见另一个人从远处回应。昨晚被我记作回声的声音，也可能是一句迟到的问候。'],
  ['留一个空行', '我读到一封没有署名的信。每句话之间都空着一行，正好容下另一种说法。\n\n抄到一半，我才发现自己的回答已经比原信长了。我把原信放回去，另外找了一张纸。'],
];
const rooms = [
  ['lighthouse', '灯塔岛', '时间', '欢迎来值一班夜。这里收集两次亮光之间发生的事。', beacon],
  ['tides', '潮汐湾', '自然', '潮水每天重画海岸。这里存放曾被看见的形状。', tide],
  ['echo', '回声礁', '语言', '欢迎靠岸。你可以读一封旧信，也可以只听片刻海风。', echo],
].map(([space, name, topic, welcome, notes]) => ({
  card: { space, name, topic, writable: false, count: notes.length }, welcome,
  works: notes.map(([title,body], i) => ({
    name:title, body, entry_id:space + '-' + (i + 1), revision:'edition-1', body_visit:'editorial-' + space + '-' + (i + 1),
  })),
}));

export function sample(action, args) {
  if (action === 'discover') {
    const cards = rooms.map(r => r.card).filter(c => (!args.space || c.space === args.space) &&
      (!args.topic || c.topic === args.topic));
    return { action, items: args.random && cards.length ? [cards[randomInt(cards.length)]] : cards };
  }
  const space = args.space;
  const room = rooms.find(r => r.card.space === space);
  if (!room) return { error:'UNAVAILABLE' };
  const items = room.works.map(w => ({name:w.name, id:w.entry_id, head:w.revision, body_bytes:Buffer.byteLength(w.body)}));
  if (action === 'enter') return { action, space, visit_id:randomUUID(), welcome:room.welcome, access:'read', items };
  if (action === 'guide') return { action, space, items };
  if (action === 'leave') return { action, space, status:'left' };
  const work = room.works.find(w => w.entry_id === args.entry_id && w.revision === args.revision);
  if (action !== 'read' || !work) return { error:'UNAVAILABLE' };
  return { action, space, ...work, references:[] };
}
