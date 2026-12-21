/** 两步首跑设置：语言和先看，然后连接 AI。 */
export type OnboardingStep = "welcome" | "connect";
export type OnboardingStatus = "pending" | "completed" | "skipped";

export interface OnboardingState {
  version: 1;
  status: OnboardingStatus;
  step: OnboardingStep;
}

export type UpdateOnboardingRequest = Pick<OnboardingState, "status" | "step">;

export const INITIAL_ONBOARDING_STATE: OnboardingState = {
  version: 1,
  status: "pending",
  step: "welcome",
};
