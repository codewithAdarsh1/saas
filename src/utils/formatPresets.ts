import type { ContentFormatId, PinSearchResult } from '../types/studio';

export type EffectiveFormatId = Exclude<ContentFormatId, 'auto'>;

export interface FormatRuleSet {
  id: EffectiveFormatId;
  label: string;
  shortLabel: string;
  description: string;
  wantGuidance: string;
  avoidTerms: string[];
  seedQueries: string[];
  strictGateHint: string;
}

export const FORMAT_OPTIONS: Array<{ id: ContentFormatId; label: string }> = [
  { id: 'auto', label: 'Format: Auto' },
  { id: 'story_pov', label: 'Story / POV Only' },
  { id: 'ai_talking_food', label: 'AI Talking Food & Veggies' },
  { id: 'food_construction', label: 'Food Construction (Mini AI)' },
  { id: 'comparison_explainer', label: 'Comparison / Explainer' },
  { id: 'any', label: 'Any Format' },
];

const PROMO_SPAM_TERMS = [
  'dm for free prompt',
  'dm for prompt',
  'comment prompt',
  'buy prompt',
  'link in bio for prompt',
  'free prompts & guides',
  'soon shop opening',
  'virtual staging',
];

const GAMEPLAY_AVOID_TERMS = [
  'gameplay',
  'facecam',
  'walkthrough',
  'speedrun',
  'let\'s play',
  'lets play',
  'trolling',
  'brookhaven trolling',
  'how to get infinite robux',
  'infinite robux',
  'free robux',
  'how to build',
  'cozy house',
  'house design',
  'house build',
  'build tutorial',
  'game review',
  'live stream',
  'livestream',
  'unboxing',
  'tier list',
  'playing the game',
  'my dad works for roblox',
  'dress to impress outfit',
  'obby walkthrough',
  'script',
  'exploit',
];

const REAL_RECIPE_AVOID_TERMS = [
  'easy recipe',
  'full recipe',
  'how to make',
  'sesame chicken',
  'ingredients',
  'meal prep',
  'meal ideas',
  'easy meal',
  'peppered rice',
  'delish food recipes',
  'restaurant review',
  'cooking tutorial',
  'clay stove',
  'mukbang',
  'jewelry maker',
  'kitchen hack',
];

const INDIAN_HINGLISH_PATTERN =
  /\b(pani\s*puri|panipuri|golgappa|gol\s*gappa|puchka|aloo|allu|aaloo|bhindi|gobhi|gobi|pyaz|pyaaz|tamatar|mirch|mirchi|sabji|sabzi|aam|kela|sev|chaat|samosa|jalebi|chai|biryani|dal|roti|paratha|dosa|idli|vada|thele|thela|ghar\s*ki|hotel\s*vali|hotel\s*wali|thele\s*vali|thele\s*wali|desi|hindi|hinglish|urdu|kahani|lovestory|love\s*story|bharat|india|indian|bacho|ki\s*kahani|ki\s*lovestory|aur)\b/i;

const FOOD_CONSTRUCTION_PATTERN =
  /\b(construction|miniature\s*workers?|tiny\s*workers?|tiny\s*builders?|mini\s*builders?|mini\s*chefs?|ai\s*builders?|constructing\s*food|building\s*food|food\s*construction)\b/i;

const AI_TALKING_FOOD_PATTERN =
  /\b(ai\s*(?:pani\s*puri|food|fruit|veg|vegetable|veggie|sabji|sabzi|aloo|allu|bhindi|golgappa|samosa|jalebi|chai|biryani)|talking\s*(?:food|fruit|vegetable|veggie|potato|onion|tomato)|(?:aloo|allu|bhindi|gobhi|fruit|vegetable|sabji|sabzi)\s*(?:story|love\s*story|lovestory|kahani|cartoon|3d|ai))\b/i;

const COMPARISON_PATTERN =
  /\b(vs\.?|versus|difference|compare|comparison|comparison\s*reel|thele\s*v?a?li|hotel\s*v?a?li|ghar\s*ki|street\s*vs|home\s*vs|cheap\s*vs\s*expensive|3\s*types)\b/i;

const STORY_POV_PATTERN =
  /\b(roblox|minecraft|gacha|in\s*this\s*town|story|stories|pov|lore|part\s*\d|pt\.?\s*\d|episode|kahani|drama|emotional|horror\s*story|twist|countdown)\b/i;

export function isHinglishOrIndianQuery(query: string): boolean {
  return INDIAN_HINGLISH_PATTERN.test(query) || /[\u0900-\u097F]/.test(query);
}

export function resolveEffectiveFormat(
  query: string,
  selected: ContentFormatId = 'auto',
): EffectiveFormatId {
  if (selected !== 'auto') return selected;
  const q = query.trim().toLowerCase();
  if (!q) return 'any';
  if (FOOD_CONSTRUCTION_PATTERN.test(q)) return 'food_construction';
  if (COMPARISON_PATTERN.test(q) && !AI_TALKING_FOOD_PATTERN.test(q)) return 'comparison_explainer';
  if (AI_TALKING_FOOD_PATTERN.test(q) || (INDIAN_HINGLISH_PATTERN.test(q) && /\b(ai|story|kahani|lovestory|love|cartoon|3d|talking)\b/i.test(q))) {
    return 'ai_talking_food';
  }
  if (STORY_POV_PATTERN.test(q)) return 'story_pov';
  return 'any';
}

export function getFormatRules(format: EffectiveFormatId, query: string): FormatRuleSet {
  const q = query.trim();
  const isIndian = isHinglishOrIndianQuery(q);

  switch (format) {
    case 'story_pov': {
      const lower = q.toLowerCase();
      const cleanedCore = q
        .replace(/\b(story|stories|pov|reel|reels|short|shorts|video|videos|ai|sad|emotional|horror|funny|hindi|hinglish)\b/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const subject = cleanedCore || q;
      const isEmotional = /\b(sad|emotional|cry|heartbreak|rescue|save|saves|kind|poor|alone|lonely|mother|mom|father|baby|dog|puppy)\b/i.test(lower);
      const isHorror = /\b(horror|scary|ghost|creepy|nightmare|dark)\b/i.test(lower);
      const baseSeed = lower.includes('roblox')
        ? [
            'in this town everyone roblox story',
            'roblox story animation pov',
            'roblox my power says story',
            'roblox emotional story animation',
            'roblox horror story animation',
          ]
        : lower.includes('minecraft')
          ? [
              'minecraft story animation pov',
              'in this town everyone minecraft',
              'minecraft horror story shorts',
              'minecraft emotional story animation',
            ]
          : isEmotional
            ? [
                q,
                `${subject} emotional 3d story`,
                `${subject} sad ai story`,
                `${subject} rescue story animation`,
                `${subject} cartoon story`,
              ]
            : isHorror
              ? [
                  q,
                  `${subject} horror story animation`,
                  `${subject} scary ai story`,
                  `${subject} suspense story reel`,
                ]
              : [
                  q,
                  `${subject} ai story 3d`,
                  `${subject} story animation`,
                  `${subject} emotional story reel`,
                ];
      return {
        id: 'story_pov',
        label: 'Story / POV Only',
        shortLabel: 'Story / POV',
        description: 'Keeps scripted narrative reels & animations. Blocks raw gameplay, facecams, trolling, Robux scams, and house builds.',
        wantGuidance:
          'ONLY scripted story/POV narrative reels (e.g., "in this town everyone...", emotional twist stories, countdowns, part 1/2 cliffhangers, character voiceover drama). REJECT normal gameplay, let\'s plays, facecams, trolling, house build tutorials, Robux guides, and silent screen recordings.',
        avoidTerms: [...GAMEPLAY_AVOID_TERMS, ...PROMO_SPAM_TERMS],
        seedQueries: baseSeed,
        strictGateHint: 'Strictly reject videos that look like normal gameplay, trolling, tutorials, facecam reactions, or build showcases instead of a story reel.',
      };
    }

    case 'ai_talking_food': {
      const foodCore = q.replace(/\b(ai|story|reel|reels|video|videos|shorts|hindi)\b/gi, '').replace(/\s+/g, ' ').trim();
      const seeds = isIndian
        ? [
            foodCore ? `ai ${foodCore} story` : 'ai pani puri story',
            'talking food 3d animation story',
            'aloo bhindi love story ai',
            'vegetable talking cartoon hindi story',
            '3d animated fruit story reel',
            'ai food comparison hindi reels',
          ]
        : [
            `${q} 3d animation`,
            'talking food 3d story animation',
            'ai talking vegetable story reel',
            '3d animated fruit drama story',
            'funny talking food animation shorts',
          ];
      return {
        id: 'ai_talking_food',
        label: 'AI Talking Food & Veggies',
        shortLabel: 'AI Talking Food',
        description: 'Hunts 3D Pixar-style talking food, vegetable love/drama stories & Hinglish AI explainers. Blocks real cooking recipes and prompt ads.',
        wantGuidance:
          'ONLY 3D AI-animated Pixar-style talking food/vegetable/fruit/character story reels — including Indian/Hindi/Hinglish viral trends like "Allu aur Bhindi ki lovestory", talking pani puri / sabzi / street-food comparisons ("thele wali vs hotel wali vs ghar ki pani puri"), talking snake/veggie village drama, or anthropomorphic 3D food animations. REJECT real cooking recipes, restaurant reviews, meal prep, and "DM for prompts" spam.',
        avoidTerms: [...REAL_RECIPE_AVOID_TERMS, ...PROMO_SPAM_TERMS],
        seedQueries: seeds,
        strictGateHint: 'Reject real human cooking recipes, normal street-food vlogs, and "DM for free prompts" spam. Keep 3D animated/talking food, veggie, fruit, or AI character stories.',
      };
    }

    case 'food_construction': {
      const foodCore = q.replace(/\b(ai|construction|miniature|tiny|workers|builders|reel|video|videos|shorts)\b/gi, '').replace(/\s+/g, ' ').trim();
      return {
        id: 'food_construction',
        label: 'Food Construction (Mini AI)',
        shortLabel: 'Food Construction',
        description: 'Hunts tiny AI workers & miniature builders constructing food. Blocks real clay-pot tutorials and prompt-seller ads.',
        wantGuidance:
          'ONLY AI-generated "construction of food" / miniature tiny workers or builders cooking, building, or assembling giant food (e.g. tiny workers making pani puri, burgers, samosa, pizza, cakes, biryani). REJECT real cooking recipes, product/jewelry ads, virtual staging, and "DM for free prompts" spam.',
        avoidTerms: [...REAL_RECIPE_AVOID_TERMS, ...PROMO_SPAM_TERMS],
        seedQueries: [
          foodCore ? `miniature workers making ${foodCore} ai` : 'miniature workers making food ai',
          'construction cooking tiny ai builders',
          'tiny workers cooking giant food ai',
          'ai miniature chef construction food',
          'tiny construction workers making pani puri',
        ],
        strictGateHint: 'Reject real human cooking videos, virtual staging ads, and "DM for prompts" spam. Keep miniature/tiny AI worker food construction animations.',
      };
    }

    case 'comparison_explainer': {
      const seeds = isIndian
        ? [
            `${q} comparison reel`,
            `${q} street vs hotel vs home`,
            'thele wali vs hotel wali pani puri',
            `${q} facts explained hindi shorts`,
            'ai food comparison 3d animation',
          ]
        : [
            `${q} comparison shorts`,
            `${q} cheap vs expensive`,
            `${q} 3 types explained reel`,
            `${q} street vs luxury vs home`,
          ];
      return {
        id: 'comparison_explainer',
        label: 'Comparison / Explainer',
        shortLabel: 'Comparison',
        description: 'Targets multi-angle contrast reels (e.g. street vs hotel vs home-made) and punchy AI explainers.',
        wantGuidance:
          'Structured comparison / contrast / multi-level explainer reels (e.g., "thele wali vs hotel wali vs ghar ki pani puri", street vs luxury vs homemade, 3 types of X explained, hygiene/taste breakdowns). REJECT generic single-clip footage, unrelated memes, and prompt ads.',
        avoidTerms: [...PROMO_SPAM_TERMS],
        seedQueries: seeds,
        strictGateHint: 'Prefer comparison, contrast, "vs", or structured 3-part explainer reels. Reject spam ads and generic unrelated clips.',
      };
    }

    case 'any':
    default:
      return {
        id: 'any',
        label: 'Any Format',
        shortLabel: 'Any',
        description: 'Open viral trend discovery without restricting the storytelling or visual format.',
        wantGuidance: '',
        avoidTerms: [...PROMO_SPAM_TERMS],
        seedQueries: [],
        strictGateHint: 'Reject spam ads, "DM for free prompts" posts, and off-topic clips.',
      };
  }
}

export function normalizeCreatorHandle(creator?: string): string {
  return (creator || '').toLowerCase().replace(/^@+/, '').trim();
}

export function matchesBlockedRule(
  video: Pick<PinSearchResult, 'title' | 'description' | 'altText' | 'visualTags' | 'creator'>,
  rules: {
    avoidTerms?: string[];
    blockedCreators?: string[];
  },
): { blocked: boolean; reason?: string } {
  const creatorHandle = normalizeCreatorHandle(video.creator);
  if (creatorHandle && rules.blockedCreators && rules.blockedCreators.length > 0) {
    const blockedSet = new Set(rules.blockedCreators.map((c) => normalizeCreatorHandle(c)).filter(Boolean));
    if (blockedSet.has(creatorHandle)) {
      return { blocked: true, reason: `Blocked creator @${creatorHandle}.` };
    }
  }

  const haystack = [
    video.title || '',
    video.description || '',
    video.altText || '',
    (video.visualTags || []).join(' '),
  ]
    .join(' ')
    .toLowerCase();

  for (const rawTerm of rules.avoidTerms || []) {
    const term = rawTerm.toLowerCase().trim();
    if (term.length < 3) continue;
    if (haystack.includes(term)) {
      return { blocked: true, reason: `Blocked by rule: "${term}".` };
    }
  }

  return { blocked: false };
}

export function mergeUniqueQueries(primary: string[], secondary: string[], maxCount = 6): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const q of [...primary, ...secondary]) {
    const cleaned = q.replace(/\s+/g, ' ').trim().slice(0, 90);
    if (!cleaned || cleaned.length < 3) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= maxCount) break;
  }
  return out;
}
