export type ChangeoverSettings = {
  revision: number;
  planning_enabled: boolean;
  automatic_opt_in: boolean;
  adoption_mode: 'manual' | 'assisted' | 'automatic';
  line_id: string | null;
  review_days: number;
  time_policy_version?: number | null;
  scrap_policy_version?: number | null;
};

export type ChangeoverSettingsResponse = {available:false} | {available:true;settings:ChangeoverSettings};
