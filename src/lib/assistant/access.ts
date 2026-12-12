export const ASSISTANT_OWNER_ID = "d5a4b2ae-60d1-486b-a6d7-faddadece184";
export function canUseAssistant(profile: { id: string; email: string; role: string } | null) {
 return !!profile && profile.id === ASSISTANT_OWNER_ID && profile.email.toLowerCase() === "bkel733@gmail.com" && profile.role === "admin";
}
