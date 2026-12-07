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
  ['token-requester-A', { id: 'u1', tenantId: 'A', venueIds: ['A1'], role: 'requester' }],
  ['token-approver-A', { id: 'u2', tenantId: 'A', venueIds: ['A1'], role: 'approver' }],
  ['token-viewer-A', { id: 'u3', tenantId: 'A', venueIds: ['A1'], role: 'viewer' }],
  ['token-approver-A2', { id: 'u4', tenantId: 'A', venueIds: ['A2'], role: 'approver' }],
  ['token-approver-B', { id: 'u5', tenantId: 'B', venueIds: ['B1'], role: 'approver' }],
  // Extra fixture: someone other than approverA2 must create A2 requests,
  // otherwise approving them would be self-approval (scenarios A18, C06).
  ['token-requester-A2', { id: 'u6', tenantId: 'A', venueIds: ['A2'], role: 'requester' }],
]);
