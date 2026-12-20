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

export type ProblemsetStatus = "not_yet" | "start" | "on_going" | "end_time";

export interface ProblemsetSummary {
  id: string;
  title: string;
  date_time: string;
  end_time: string;
  tags: string[];
  status: ProblemsetStatus;
  has_password: boolean;
  problem_count: number;
  created_at: number;
  problem_ids?: string[];
}

export interface ProblemsetDetail extends ProblemsetSummary {
  locked: boolean;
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
