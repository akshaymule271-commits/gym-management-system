export type UserRole = 'admin' | 'trainer' | 'member';

export interface AuthUser {
  id: number;
  email: string;
  username: string;
  role: UserRole;
  full_name: string;
  phone: string;
  avatar_url: string;
  is_active: number;
  trainer_id: number | null;
  member_id: number | null;
}

export interface MemberRecord {
  id: number;
  user_id: number;
  member_code: string;
  full_name: string;
  email: string;
  username: string;
  phone: string;
  avatar_url?: string;
  age: number;
  gender: 'Male' | 'Female' | 'Other';
  address: string;
  joining_date: string;
  trainer_id: number | null;
  trainer_name: string | null;
  plan_id: number | null;
  plan_name: string | null;
  plan_price: number | null;
  plan_duration: number | null;
  membership_start_date: string | null;
  membership_end_date: string | null;
  membership_status: 'Active' | 'Expiring Soon' | 'Expired' | 'Pending' | 'Pending Renewal';
  payment_status?: 'Pending' | 'Completed' | 'Unpaid';
  last_renewal_date?: string | null;
  qr_token?: string;
  latest_weight?: number | null;
  latest_bmi?: number | null;
}

export interface TrainerRecord {
  id: number;
  user_id: number;
  full_name: string;
  email: string;
  username: string;
  phone: string;
  avatar_url?: string;
  specialization: string;
  experience_years: number;
  salary: number;
  bio: string;
  assigned_count: number;
}

export interface MembershipPlan {
  id: number;
  name: string;
  duration_days: number;
  price: number;
  benefits: string;
  description: string;
  is_active: number;
  active_subscribers: number;
}

export interface PaymentRecord {
  id: number;
  member_id: number;
  member_name: string;
  member_email?: string;
  member_phone?: string;
  member_code: string;
  member_address?: string;
  plan_id: number | null;
  plan_name: string | null;
  plan_duration?: number | null;
  amount: number;
  payment_date: string;
  payment_method: 'Cash' | 'UPI' | 'Card';
  transaction_id: string;
  status: 'Pending' | 'Completed';
  confirmed_by: number | null;
  confirmed_by_name: string | null;
  confirmed_at: string | null;
  receipt_number: string;
  notes: string;
}

export interface WorkoutPlan {
  id: number;
  member_id: number;
  member_name: string;
  member_code: string;
  trainer_id: number;
  trainer_name: string;
  title: string;
  goal: string;
  exercise_name: string;
  sets: number;
  repetitions: string;
  duration_minutes: number;
  rest_seconds: number;
  schedule_day: string;
  is_completed: number;
  completed_at: string | null;
}

export interface DietPlan {
  id: number;
  member_id: number;
  member_name: string;
  member_code: string;
  trainer_id: number;
  trainer_name: string;
  meal_category: 'Breakfast' | 'Lunch' | 'Dinner' | 'Snacks';
  meal_name: string;
  food_items: string;
  quantity: string;
  calories: number;
  protein_grams: number;
  notes: string;
}

export interface AttendanceRecord {
  id: number;
  member_id: number;
  member_name: string;
  member_code: string;
  trainer_name: string | null;
  date: string;
  check_in_time: string;
  check_out_time: string | null;
  notes: string;
  duration_minutes?: number | null;
}

export interface FitnessProgressRecord {
  id: number;
  member_id: number;
  member_name?: string;
  member_code?: string;
  recorded_date: string;
  weight_kg: number;
  height_cm: number;
  bmi: number;
  body_fat_pct: number | null;
  chest_cm: number | null;
  waist_cm: number | null;
  arm_cm: number | null;
  notes: string;
}

export interface NotificationItem {
  id: number;
  user_id: number;
  title: string;
  message: string;
  category: 'membership' | 'payment' | 'workout' | 'diet' | 'general';
  is_read: number;
  created_at: string;
}
