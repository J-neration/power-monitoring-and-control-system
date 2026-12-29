/** 기록에 남은 아이디를 화면용으로: "이지은 전임 (jieunlee)", 이름이 없으면 아이디 */
export function actorLabel(actor: string | null, actorName?: string | null): string | null {
  if (!actor) return null;
  return actorName ? `${actorName} (${actor})` : actor;
}
