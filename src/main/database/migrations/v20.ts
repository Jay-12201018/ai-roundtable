// D180 / D181: optional discussion title (auto-distilled or host-renamed) and optional persisted provider reasoning text (never fed into public context).
export const migration20 = `
ALTER TABLE workflow_runs ADD COLUMN title TEXT CHECK(title IS NULL OR (length(trim(title)) > 0 AND length(title) <= 80));
ALTER TABLE messages ADD COLUMN reasoning_text TEXT;
`;
