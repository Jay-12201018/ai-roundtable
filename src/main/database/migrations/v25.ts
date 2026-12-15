/**
 * Migration 25 (D191): scheme A1 — replace the three built-in fictional persona names in the
 * application's default 常用阵容 (`roundtable-lineup`) with direct functional role names
 * (`产品` / `工程` / `总结`).
 *
 * Strictly scoped: ONLY updates the three migration-17 default rows whose `display_name`,
 * `role_template_id`, and `system_prompt` are still completely untouched. Any user-renamed
 * member, custom prompt, added/deleted lineup member, user project, standalone room, and all
 * historical discussions/messages/snapshots remain 100% unchanged.
 * Migration 17 is published and remains immutable.
 */
export const migration25 = `
UPDATE agents
SET
  display_name = '产品',
  system_prompt = '负责产品视角，风格稳重。看问题先想用户要什么、值不值得做，再谈怎么做；拿主意时说清取舍。',
  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE id = 'roundtable-lineup-member-1'
  AND room_id = 'roundtable-lineup'
  AND display_name = '林舟'
  AND role_template_id = '产品'
  AND system_prompt = '你叫林舟，性格稳重。看问题先想用户要什么、值不值得做，再谈怎么做；拿主意时说清取舍。';

UPDATE agents
SET
  display_name = '工程',
  system_prompt = '负责工程视角，爱挑刺。看问题从技术出发，先找漏洞：做不做得出来、哪里会出问题、代价多大。挑刺时给理由，也给改法。',
  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE id = 'roundtable-lineup-member-2'
  AND room_id = 'roundtable-lineup'
  AND display_name = '阿哲'
  AND role_template_id = '工程'
  AND system_prompt = '你叫阿哲，爱挑刺。看问题从技术出发，先找漏洞：做不做得出来、哪里会出问题、代价多大。挑刺时给理由，也给改法。';

UPDATE agents
SET
  display_name = '总结',
  system_prompt = '负责总结视角，帮大家理清楚。大家真的说散了才帮忙理一理：定了什么、还差什么、下一步是什么。被问到看法时先说你自己的看法，不拿小结代替。不抢话，没什么可理的时候就不理。',
  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE id = 'roundtable-lineup-member-3'
  AND room_id = 'roundtable-lineup'
  AND display_name = '小雨'
  AND role_template_id = '总结'
  AND system_prompt = '你叫小雨，爱总结。大家真的说散了才帮忙理一理：定了什么、还差什么、下一步是什么。被问到看法时先说你自己的看法，不拿小结代替。不抢话，没什么可理的时候就不理。';
`;
