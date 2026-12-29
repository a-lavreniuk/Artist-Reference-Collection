// English retrieval phrases and bilingual evidence in captions or catalog labels.
const framing: [string, RegExp][] = [
  ['close-up', /крупн[а-я]* план[а-я]*|крупно в кадре|лицо занимает (?:почти )?весь кадр|close up|closeup|tight framing|headshot/],
  ['full body shot', /в полный рост|полн[а-я]* рост[а-я]*|с головы до ног|full (?:body|length)/],
  ['medium shot', /средн[а-я]* план[а-я]*|по пояс|waist up|medium shot/],
  ['wide shot', /общ[а-я]* план[а-я]*|дальн[а-я]* план[а-я]*|wide shot|long shot/],
  ['high angle view', /(?:вид|ракурс[а-я]*|съемк[а-я]*|камер[а-я]*|снят[а-я]*|угл[а-я]*)(?: [а-я]+){0,6} сверху|с верхней точки|с высокой точки|с высоты птичьего полета|high (?:camera )?angle|overhead(?! light)|top down|bird s eye|from above/],
  ['low angle view', /(?:вид|ракурс[а-я]*|съемк[а-я]*|камер[а-я]*|снят[а-я]*|угл[а-я]*)(?: [а-я]+){0,6} снизу|с нижней точки|с низкой точки|low (?:camera )?angle|worm s eye|from below/],
  ['side profile', /профил[ьея]|вид сбоку|боком к камере|side view|side profile|in profile/],
  ['rear view', /со спины|вид сзади|спиной к камере|rear view|from behind/],
  ['front view', /анфас|фронтальн[а-я]*|вид спереди|front view/],
  ['centered composition', /по центру|в центре кадра|центрированн[а-я]*|centered composition/],
  ['symmetrical composition', /симметр[а-я]*|symmetr[a-z]*/],
  ['rule of thirds', /правил[а-я]* третей|rule of thirds/],
  ['diagonal composition', /диагональн[а-я]* композиц[а-я]*|diagonal composition/],
  ['over the shoulder', /через плечо|over the shoulder/]
];
const subjects: [string, RegExp][] = [
  ['anime', /аниме|anime/],
  ['manga', /манга|манги|manga/],
  ['digital illustration', /цифров[а-я]* иллюстрац[а-я]*|digital illustration/],
  ['concept art', /концепт арт|концептарт|concept art/],
  ['sketch', /скетч[а-я]*|наброс[а-я]*|эскиз[а-я]*|sketch/],
  ['pencil drawing', /карандаш[а-я]*|графит[а-я]*|pencil[s]?|graphite/],
  ['ink drawing', /тушь[ю]?|туши|чернил[а-я]*|ink|inking|inked|pen and ink/],
  ['digital painting', /цифров[а-я]* живопис[а-я]*|digital painting/],
  ['silhouette', /силуэт[а-я]*|silhouettes?/],
  ['cross hatching', /перекрестн[а-я]* штриховк[а-я]*|cross hatching/],
  ['watercolor', /акварел[а-я]*|watercolor|watercolour/],
  ['oil painting', /масляная живопись|маслом|oil painting/],
  ['vector illustration', /векторн[а-я]* иллюстрац[а-я]*|vector illustration/],
  ['line art', /лайнарт|контурн[а-я]* рисун[а-я]*|line art|lineart|line drawing/],
  ['cel shading', /сел шейдинг|селшейдинг|cel shading/],
  ['3d render', /три дэ|3d рендер|3d render/],
  ['comic', /комикс[а-я]*|comic/],
  ['face', /лиц[оаеу]|лицом|face/],
  ['looking at the camera', /(?:смотрит|взгляд)(?: [а-я]+){0,4} (?:камеру|объектив|зрителя)|eye contact|looking (?:directly )?(?:at|into) (?:the )?(?:camera|viewer|lens)/],
  ['person', /человек[а-я]*|person|someone/],
  ['woman', /женщин[а-я]*|девуш[а-я]*|woman|girl/],
  ['man', /мужчин[а-я]*|парень|man/],
  ['portrait', /портрет[а-я]*|portrait/],
  ['wearing glasses', /очки|очках|очками|glasses|eyeglasses|spectacles|sunglasses/],
  ['black and white photo', /черно бел[а-я]*|монохром[а-я]*|black and white|monochrome|grayscale|greyscale/],
  ['seashore', /мор[еяю]|побереж[а-я]*|пляж[а-я]*|океан[а-я]*|beach|sea|seaside|ocean|shore/],
  ['street', /улиц[а-я]*|street|sidewalk/],
  ['buildings', /домами|дома|здани[а-я]*|buildings?/],
  ['trees', /деревья[а-я]*|дерев[оа]|trees?/],
  ['green foliage', /листв[а-я]*|зелен[ьи]|растительность|greenery|foliage/],
  ['window', /окн[а-я]*|окон|windows?/],
  ['room', /комнат[а-я]*|помещени[а-я]*|интерьер[а-я]*|room|interior|indoors?/],
  ['mountains', /горы|горах|mountains?/],
  ['forest', /лес[ау]?|forest/],
  ['sunset', /закат[а-я]*|sunset/],
  ['backlight', /контров[а-я]* свет|backlit|backlight/],
  ['night', /ночь|ночью|ночн[а-я]*|night/]
];

const concepts = [...framing, ...subjects].map(([en, pattern], i) => ({
  en, framing: i < framing.length, test: new RegExp('(?:^| )(?:' + pattern.source + ')(?= |$)')
}));
const normalize = (s: string) => s.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function queryConcepts(query: string) {
  const text = normalize(query).split(/ (?:без|without) /)[0];
  if (/(?:^| )(?:не|без|no|without|not) /.test(text)) return [];
  return concepts.filter(c => c.test.test(text));
}

const conflicts = new Map<string, typeof concepts>();
for (const group of [
  ['high angle view', 'low angle view'],
  ['front view', 'rear view', 'side profile'],
  ['close-up', 'full body shot'],
  ['pencil drawing', 'ink drawing', 'watercolor', 'oil painting', 'digital painting']
]) {
  for (const name of group) {
    conflicts.set(name, concepts.filter(c => c.en !== name && group.includes(c.en)));
  }
}
const materials = new Set(['pencil drawing', 'ink drawing', 'watercolor', 'oil painting', 'digital painting']);

export function evidenceBoost(wanted: typeof concepts, caption: string, tags: string[], art = '') {
  if (!wanted.length) return 0;
  const text = normalize(caption.split('Visible text:')[0]);
  const labels = tags.map(normalize);
  const analysis = normalize(art);
  let found = 0, total = 0, penalty = 0, tagged = 0;
  // getArtSearchText prefixes measured monochrome before any generated labels.
  const monoBonus = wanted.some(c => c.en === 'black and white photo')
    && analysis.startsWith('black and white monochrome') ? 0.05 : 0;
  for (const c of wanted) {
    const material = materials.has(c.en);
    const weight = c.framing || material || c.en === 'sketch' ? 2 : 1;
    total += weight;
    const tag = labels.some(label => c.test.test(label));
    const direct = c.test.test(analysis);
    const described = c.test.test(text);
    const opposite = conflicts.get(c.en)?.filter(other => !wanted.includes(other)) ?? [];
    const opposedTag = opposite.some(other => labels.some(label => other.test.test(label)));
    const opposedArt = opposite.some(other => other.test.test(analysis));
    // Explicit labels take priority. Mixed media are valid, contradictory angles are uncertain.
    if (tag && c.framing && (opposedArt || opposedTag)) {
      tagged += weight;
      found += weight * 0.4;
    } else if (tag) {
      tagged += weight;
      found += weight;
    } else if (opposedTag || opposedArt || opposite.some(other => other.test.test(text))) {
      if (direct && material) found += weight;
      else if (direct && !opposedTag) found += weight * 0.35;
      else penalty += weight * (material ? 0.09 : 0.2);
    } else if (direct || described) {
      found += weight;
    }
  }
  const coverage = found / total;
  const max = wanted.some(c => c.framing || materials.has(c.en)) ? 0.16 : 0.1;
  const complete = wanted.length > 1 && found === total ? 0.06 : 0;
  return max * coverage ** 2 + complete + monoBonus + (0.05 * tagged - penalty) / total;
}
