import { Keyboard, Settings2, Vault, X } from "lucide-solid";
import { Show, createSignal, type JSX } from "solid-js";
import { t } from "../i18n";
import type { WindowStore } from "../state/store";
import { formatShortcutInline } from "../utils/keybinds";

interface Step {
  icon: () => JSX.Element;
  title: string;
  body?: string;
  action: string;
  run: () => void;
}

/** Desktop first start: Nib is an editor without any setup; this corner card offers the rest. */
export function Onboarding(props: { store: WindowStore }) {
  const [index, setIndex] = createSignal(0);
  const key = (id: string) => formatShortcutInline(props.store.keymap.keyOf(id));

  const steps = (): Step[] => [
    {
      icon: () => <Vault size={15} />,
      title: t("Set up a vault"),
      body: t("Optional sync with GitHub or R2."),
      action: t("Set Up Vault"),
      run: () => props.store.openVaultSetup(null),
    },
    {
      icon: () => <Keyboard size={15} />,
      title: t("See the commands"),
      body: t("{shortcuts} Shortcuts · {palette} Commands", {
        shortcuts: key("nib:shortcuts") || "⌘/",
        palette: key("nib:command-palette") || "⇧⌘P",
      }),
      action: t("Show Shortcuts"),
      run: () => props.store.openShortcuts(),
    },
    {
      icon: () => <Settings2 size={15} />,
      title: t("Adjust settings"),
      action: t("Open Settings"),
      run: () => props.store.openSettings(),
    },
  ];

  const step = () => steps()[index()];
  const last = () => index() >= steps().length - 1;
  const next = () => (last() ? props.store.finishOnboarding() : setIndex((i) => i + 1));

  return (
    <Show when={props.store.onboardingOpen() && !props.store.isMobile()}>
      <div class="nib-onboarding" role="dialog" aria-label={t("Welcome to Nib")}>
        <div class="nib-onboarding-head">
          <span class="nib-onboarding-icon">{step().icon()}</span>
          <span class="nib-onboarding-title">{step().title}</span>
          <span class="nib-onboarding-count">
            {index() + 1}/{steps().length}
          </span>
          <button class="nib-icon-btn" title={t("Skip")} onClick={() => props.store.finishOnboarding()}>
            <X size={13} />
          </button>
        </div>
        <Show when={step().body}>
          <div class="nib-onboarding-body">{step().body}</div>
        </Show>
        <div class="nib-onboarding-actions">
          <button class="nib-secondary-btn" onClick={() => props.store.finishOnboarding()}>
            {t("Skip")}
          </button>
          <span class="nib-onboarding-spacer" />
          <button
            class="nib-secondary-btn"
            onClick={() => {
              step().run();
              next();
            }}
          >
            {step().action}
          </button>
          <button class="nib-primary-btn" onClick={next}>
            {last() ? t("Done") : t("Continue")}
          </button>
        </div>
      </div>
    </Show>
  );
}
