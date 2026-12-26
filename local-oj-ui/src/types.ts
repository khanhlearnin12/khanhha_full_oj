export type UserRole = "user" | "ta" | "admin";

export interface AuthUser {
  id: number;
  email: string;
  name: string;
  picture: string;
  role: UserRole;
  created_at: string;
  last_login: string;
}

export type Language = "cpp" | "c" | "python";

export type Verdict = "AC" | "WA" | "TLE" | "RE" | "CE";

export interface ProblemAsset {
  name: string;
  url: string;
}

export interface ProblemSummary {
  id: string;
  title: string;
  test_count: number;
  image_count?: number;
  pdf_count?: number;
}

export interface SampleTest {
  name: string;
  input: string;
  output: string;
}

export interface ProblemDetail extends ProblemSummary {
  statement: string;
  sample: SampleTest | null;
  images?: ProblemAsset[];
  pdfs?: ProblemAsset[];
}

export interface TestCaseResult {
  test: string;
  verdict: Verdict;
  time_ms: number;
  detail: string;
}

export interface SubmissionResponse {
  overall: Verdict;
  compile_error: string | null;
  results: TestCaseResult[];
  submission_id?: string;
}

export interface SubmissionSummary {
  id: string;
  problem_id: string;
  problemset_id?: string;
  language: Language;
  time_limit: number;
  overall: Verdict;
  created_at: number;
  code_preview: string;
}

export interface SubmissionDetail extends SubmissionSummary {
  code: string;
  compile_error: string | null;
  results: TestCaseResult[];
}

export interface SubmissionListResponse {
  problem_id: string;
  problemset_id?: string;
  /** Submission hiện có thể thấy: mọi problemset cũ + (current nếu đã AC). */
  submissions: SubmissionSummary[];
  /** Đã có ít nhất 1 AC trong problemset hiện tại cho bài này. */
  current_unlocked: boolean;
  /** Số submission của problemset hiện tại đang bị ẩn (chưa có AC). */
  hidden_current_count: number;
  /** Đã AC >= threshold lần trên bài này và lần AC gần nhất cũ hơn lock_days -> khoá "Hiện danh sách". */
  review_locked: boolean;
  /** Tổng số AC của bài trên mọi problemset. */
  review_ac_count: number;
  /** Thời điểm AC gần nhất (ms), hoặc null nếu chưa có AC. */
  latest_ac_at: number | null;
  /** Ngưỡng AC để bắt đầu tính khoá (mặc định 5). */
  review_threshold: number;
  /** Số ngày kể từ lần AC gần nhất thì khoá (mặc định 3). */
  review_lock_after_days: number;
}

export type ProblemsetStatus = "not_yet" | "start" | "on_going" | "end_time";

export interface ProblemsetSummary {
  id: string;
  title: string;
  date_time: string;
  end_time: string;
  tags: string[];
  /** Trạng thái tự tính theo lịch (not_yet/start/on_going/end_time). */
  status: ProblemsetStatus;
  /** Trạng thái người dùng chọn thủ công trong form (khi không đặt lịch). */
  manual_status?: ProblemsetStatus;
  has_password: boolean;
  problem_count: number;
  created_at: number;
  problem_ids?: string[];
}

export interface ProblemsetDetail extends ProblemsetSummary {
  locked: boolean;
  /** Token được cấp sau khi problemset đã end (đã nhập lại mật khẩu). */
  unlocked_after_end?: boolean;
  problems: ProblemSummary[];
}

export interface BulkImportItem {
  id: string;
  title: string;
  test_count: number;
  image_count: number;
  pdf_count: number;
  overwritten: boolean;
}

export interface BulkImportSkipped {
  folder: string;
  reason: string;
}

export interface BulkImportResponse {
  imported: BulkImportItem[];
  skipped: BulkImportSkipped[];
  failed: BulkImportSkipped[];
  problemset_id?: string | null;
  problemset_title?: string | null;
}
