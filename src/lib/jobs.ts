export type Job = {
  id: string; title: string; description: string; experience: string; department: string;
  employment_type: string | null; status: 'draft' | 'active' | 'closed'; created_at?: string; updated_at: string;
};
export type JobSummary = Pick<Job, 'id' | 'title' | 'department' | 'employment_type' | 'status' | 'updated_at'>;
export const TYPE_LABELS: Record<string, string> = { full_time: 'Full time', part_time: 'Part time', contract: 'Contract', internship: 'Internship' };
export const STATUS_LABELS = { draft: 'Draft', active: 'Active', closed: 'Closed' };
