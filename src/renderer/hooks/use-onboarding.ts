import { useEffect, useRef, useState } from "react";
import type {
  OnboardingState,
  OnboardingStep,
  UpdateOnboardingRequest,
} from "@/shared/types/onboarding.js";
import { INITIAL_ONBOARDING_STATE } from "@/shared/types/onboarding.js";
import {
  getOnboardingState,
  updateOnboardingState,
  waitForRuntime,
} from "@/renderer/api/api.js";
import { useReadyRuntimeGeneration } from "@/renderer/features/desktop/runtime-connection.js";

export function useOnboarding(eligible: boolean) {
  const generation = useReadyRuntimeGeneration();
  const [state, setState] = useState<OnboardingState>();
  const [error, setError] = useState<string>();
  const [replaying, setReplaying] = useState(false);
  const [retry, setRetry] = useState(0);
  const revision = useRef(0);

  useEffect(() => {
    if (!eligible || replaying) return;
    const current = ++revision.current;
    let active = true;
    setError(undefined);
    void waitForRuntime()
      .then(getOnboardingState)
      .then((value) => {
        if (active && current === revision.current) setState(value);
      })
      .catch((cause) => {
        if (active && current === revision.current)
          setError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      active = false;
    };
  }, [eligible, generation, replaying, retry]);

  async function save(input: UpdateOnboardingRequest) {
    ++revision.current;
    const value = await updateOnboardingState(input);
    setState(value);
    if (value.status !== "pending") setReplaying(false);
  }

  // 从设置中重播只保留在屏幕上：关闭它离开保存状态原样，所以Home不再出现设置。
  async function changeStep(step: OnboardingStep) {
    if (replaying) setState((value) => (value ? { ...value, step } : value));
    else await save({ status: "pending", step });
  }

  function open() {
    ++revision.current;
    setError(undefined);
    setState({ ...INITIAL_ONBOARDING_STATE });
    setReplaying(true);
  }

  function close() {
    setReplaying(false);
    setRetry((value) => value + 1);
  }

  return {
    state,
    error,
    replaying,
    save,
    changeStep,
    open,
    close,
    retry: () => setRetry((value) => value + 1),
  };
}
