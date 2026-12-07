export const STATUSES = ['DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED'] as const;
export type RequestStatus = (typeof STATUSES)[number];

export interface RequestRow {
  id: string;
  tenant_id: string;
  venue_id: string;
  created_by: string;
  status: RequestStatus;
  currency: string;
  total_minor: number;
  decision_note: string | null;
  decided_by: string | null;
  created_at: Date;
  submitted_at: Date | null;
  decided_at: Date | null;
}

export interface ItemRow {
  id: string;
  line_no: number;
  description: string;
  quantity: number;
  unit_price_minor: number;
  line_total_minor: number;
}
