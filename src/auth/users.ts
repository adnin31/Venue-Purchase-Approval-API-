export type Role = 'requester' | 'approver' | 'viewer';

export interface AuthUser {
  id: string;
  tenantId: string;
  venueIds: string[];
  role: Role;
}

/**
 * Static token map (no login/registration by design).
 * Identity, tenant and venue scope come ONLY from here, never from the request body.
 */
export const TOKENS: ReadonlyMap<string, AuthUser> = new Map<string, AuthUser>([
  ['token-u1', { id: 'u1', tenantId: 'A', venueIds: ['A1'], role: 'requester' }],
  ['token-u2', { id: 'u2', tenantId: 'A', venueIds: ['A1'], role: 'approver' }],
  ['token-u3', { id: 'u3', tenantId: 'A', venueIds: ['A1'], role: 'viewer' }],
  ['token-u4', { id: 'u4', tenantId: 'A', venueIds: ['A2'], role: 'approver' }],
  ['token-u5', { id: 'u5', tenantId: 'B', venueIds: ['B1'], role: 'approver' }],
]);
