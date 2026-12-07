import { AuthUser } from './users';

/** The only visibility rule. Anything not visible is answered with 404 (non-disclosure). */
export function canSee(
  user: AuthUser,
  request: { tenant_id: string; venue_id: string; created_by: string },
): boolean {
  if (request.tenant_id !== user.tenantId) return false;
  if (user.role === 'requester') return request.created_by === user.id;
  return user.venueIds.includes(request.venue_id);
}

export function canSeeVenue(user: AuthUser, venueId: string): boolean {
  return user.venueIds.includes(venueId);
}
