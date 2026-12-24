package main

import "fmt"

// BodyMode exposes the per-agent body machine mode to the UI: "auto" or
// "active". An agent without a kernel (selector/creation windows) reports the
// default auto.
func (s *AppService) BodyMode() string {
	if s == nil || s.kernel == nil {
		return BodyModeAuto
	}
	return s.kernel.BodyMode()
}

// SetBodyMode persists and applies the selected body machine mode. The kernel
// is the single source of truth; the UI re-reads BodyMode after this succeeds.
// The call returns an error for an invalid value or a failed write.
func (s *AppService) SetBodyMode(mode string) error {
	if s == nil || s.kernel == nil {
		return fmt.Errorf("智能体还没启动")
	}
	return s.kernel.SetBodyMode(mode)
}

// ConsciousSpeechPoint is called by the frontend speech gate at an eligible
// point inside a TTS segment. The director checks f and its own deadline; when
// it selects a god/form it dispatches a queued "conscious" body command.
func (s *AppService) ConsciousSpeechPoint(windowMs int, profile string) ConsciousSpeechResult {
	if s == nil || s.kernel == nil || s.kernel.conscious == nil {
		return ConsciousSpeechResult{}
	}
	if profile != "" {
		s.kernel.conscious.SetProfile(profile)
	}
	return s.kernel.conscious.SpeechPoint(windowMs, profile)
}
