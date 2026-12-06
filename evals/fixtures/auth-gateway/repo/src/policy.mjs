const ROLE_PERMS = {
  viewer: ["read"],
  editor: ["read", "write"],
  admin: ["read", "write", "delete"],
};

export function canPerform(role, action) {
  const perms = ROLE_PERMS[role] || [];
  return perms.includes(action);
}
