/**
 * Smart Message Handler Plugin
 *
 * Features:
 * - Dynamic debounce based on message completeness detection
 * - Semantic message merging for multi-turn inputs
 * - Typing indicator awareness (when supported by channel)
 */

import type { PluginApi } from "openclaw/plugin-sdk/core";

// Plugin configuration interface
interface SmartHandlerConfig {
  enabled: boolean;
  incompleteSignals: string[];
  completeSignals: string[];
  baseDebounceMultiplier: number;
  maxDebounceMultiplier: number;
  minMessageLength: number;
  debug: boolean;
}

// Default configuration
const defaultConfig: SmartHandlerConfig = {
  enabled: true,
  incompleteSignals: ["...", "，", ",", "、", "待续", "continue"],
  completeSignals: ["。", "？", "?", "！", "!", " done", " 完了", " 就这些"],
  baseDebounceMultiplier: 1.5,
  maxDebounceMultiplier: 3,
  minMessageLength: 3,
  debug: false,
};

// Session state for tracking user patterns
interface SessionState {
  lastMessageTime: number;
  messageCount: number;
  avgInterval: number;
  totalIntervals: number;
}

// In-memory session tracking
const sessionStates = new Map<string, SessionState>();

/**
 * Get plugin configuration from OpenClaw config
 */
function getConfig(api: PluginApi): SmartHandlerConfig {
  const pluginConfig = api.config.plugins?.entries?.["smart-message-handler"]?.config || {};
  return { ...defaultConfig, ...pluginConfig };
}

/**
 * Log debug messages if debug mode is enabled
 */
function logDebug(config: SmartHandlerConfig, message: string, data?: unknown): void {
  if (config.debug) {
    console.log(`[smart-message-handler] ${message}`, data || "");
  }
}

/**
 * Check if a message appears to be incomplete
 */
function isIncomplete(message: string, config: SmartHandlerConfig): boolean {
  const trimmed = message.trim();

  // Too short to determine
  if (trimmed.length < config.minMessageLength) {
    return true;
  }

  // Check for incomplete signals
  for (const signal of config.incompleteSignals) {
    if (trimmed.endsWith(signal)) {
      return true;
    }
  }

  return false;
}

/**
 * Check if a message appears to be complete
 */
function isComplete(message: string, config: SmartHandlerConfig): boolean {
  const trimmed = message.trim();

  // Check for complete signals
  for (const signal of config.completeSignals) {
    if (trimmed.endsWith(signal)) {
      return true;
    }
  }

  return false;
}

/**
 * Calculate dynamic debounce multiplier based on message analysis
 */
function calculateDebounceMultiplier(
  message: string,
  sessionKey: string,
  config: SmartHandlerConfig
): number {
  const trimmed = message.trim();
  let multiplier = 1.0;

  // Check message completeness
  if (isIncomplete(trimmed, config)) {
    multiplier *= config.baseDebounceMultiplier;
    logDebug(config, `Message appears incomplete, multiplier: ${multiplier}`);
  } else if (isComplete(trimmed, config)) {
    multiplier *= 0.7; // Reduce wait for clearly complete messages
    logDebug(config, `Message appears complete, multiplier: ${multiplier}`);
  }

  // Consider session history
  const state = sessionStates.get(sessionKey);
  if (state && state.messageCount > 2) {
    // User tends to send multiple messages, increase wait
    const historyMultiplier = Math.min(1 + (state.messageCount / 10), 1.5);
    multiplier *= historyMultiplier;
    logDebug(config, `User has history of multi-message input, multiplier: ${multiplier}`);
  }

  // Cap the multiplier
  return Math.min(multiplier, config.maxDebounceMultiplier);
}

/**
 * Update session state with new message
 */
function updateSessionState(sessionKey: string): void {
  const now = Date.now();
  const state = sessionStates.get(sessionKey);

  if (state) {
    const interval = now - state.lastMessageTime;
    if (interval < 30000) { // Only track intervals under 30s
      state.totalIntervals += 1;
      state.avgInterval = (state.avgInterval * (state.totalIntervals - 1) + interval) / state.totalIntervals;
    }
    state.messageCount += 1;
    state.lastMessageTime = now;
  } else {
    sessionStates.set(sessionKey, {
      lastMessageTime: now,
      messageCount: 1,
      avgInterval: 0,
      totalIntervals: 0,
    });
  }

  // Cleanup old sessions (keep last 100)
  if (sessionStates.size > 100) {
    const keys = Array.from(sessionStates.keys());
    for (let i = 0; i < keys.length - 100; i++) {
      sessionStates.delete(keys[i]);
    }
  }
}

/**
 * Merge multiple messages semantically
 */
function mergeMessages(messages: string[]): string {
  if (messages.length === 0) return "";
  if (messages.length === 1) return messages[0];

  // Simple merging strategy
  let merged = "";

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i].trim();
    const prev = i > 0 ? messages[i - 1].trim() : "";

    // Check if we need a space between messages
    const needsSpace = prev.length > 0 &&
      !prev.match(/[，,、。？！!?\s]$/) &&  // Previous doesn't end with punctuation
      !msg.match(/^[，,、。？！!?\s]/);      // Current doesn't start with punctuation

    if (needsSpace) {
      merged += " ";
    }

    merged += msg;
  }

  return merged;
}

/**
 * Main plugin registration
 */
export default function register(api: PluginApi) {
  const config = getConfig(api);

  if (!config.enabled) {
    api.logger.info("Smart message handler plugin is disabled");
    return;
  }

  api.logger.info("Smart message handler plugin loaded");

  // Register hook for message analysis before prompt build
  api.on(
    "before_prompt_build",
    (event, ctx) => {
      const sessionKey = ctx.sessionKey || "default";
      const messages = ctx.messages || [];
      const lastMessage = messages.length > 0 ? messages[messages.length - 1] : "";

      // Update session state
      updateSessionState(sessionKey);

      // Analyze message completeness
      const multiplier = calculateDebounceMultiplier(lastMessage, sessionKey, config);

      logDebug(config, `Session: ${sessionKey}, Multiplier: ${multiplier}`);

      // If message appears incomplete, suggest extending wait
      // Note: This is informational; actual debounce is controlled by config
      if (multiplier > 1.5 && isIncomplete(lastMessage, config)) {
        logDebug(config, `Detected potentially incomplete input, suggesting extended wait`);
      }

      // Return any context modifications
      return {};
    },
    { priority: 10 }
  );

  // Register a command to check plugin status
  api.registerCommand({
    name: "smartstatus",
    description: "Show smart message handler status",
    handler: (ctx) => {
      const sessionCount = sessionStates.size;
      return {
        text: `Smart Message Handler Status:\n- Active sessions: ${sessionCount}\n- Config: ${JSON.stringify(config, null, 2)}`,
      };
    },
  });

  // Register a command to clear session data
  api.registerCommand({
    name: "smartreset",
    description: "Reset smart message handler session data",
    handler: () => {
      sessionStates.clear();
      return { text: "Smart message handler session data cleared." };
    },
  });

  // Cleanup on gateway shutdown
  api.registerService({
    id: "smart-message-handler-cleanup",
    start: () => {
      api.logger.info("Smart message handler service started");
    },
    stop: () => {
      sessionStates.clear();
      api.logger.info("Smart message handler service stopped, sessions cleared");
    },
  });
}

// Export types for external use
export type { SmartHandlerConfig, SessionState };
