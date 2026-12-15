import type { TFunction } from "i18next";
import { EmailIcon } from "outline-icons";
import * as React from "react";
import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { errToString } from "@shared/utils/error";
import Button from "~/components/Button";
import ConfirmationDialog from "~/components/ConfirmationDialog";
import Heading from "~/components/Heading";
import Input from "~/components/Input";
import Scene from "~/components/Scene";
import Text from "~/components/Text";
import useRequest from "~/hooks/useRequest";
import useStores from "~/hooks/useStores";
import { client } from "~/utils/ApiClient";
import { BadRequestError, ConflictError } from "~/utils/errors";
import SettingRow from "./components/SettingRow";

/**
 * Admin settings page showing the outgoing email (SMTP) configuration and
 * where each value comes from.
 *
 * @returns the email settings scene.
 */
function Email() {
  const { t } = useTranslation();

  const fetchSettings = useCallback(async () => {
    const res: { data: EmailSettingsState } = await client.post(
      "/emailSettings.info",
      {}
    );
    return res.data;
  }, []);

  const { data, error, request } = useRequest(fetchSettings, true);
  // Bumped on each reload so the form starts again from the fresh settings.
  const [formKey, setFormKey] = useState(0);

  const handleRetry = useCallback(() => {
    void request();
  }, [request]);

  const handleReload = useCallback(async () => {
    const reloaded = await request();
    if (reloaded) {
      setFormKey((key) => key + 1);
    } else {
      toast.error(t("Email settings could not be loaded."));
    }
  }, [request, t]);

  const renderContent = () => {
    if (data) {
      return (
        <EmailSettingsForm
          key={formKey}
          initialState={data}
          onReload={handleReload}
        />
      );
    }

    if (error) {
      return (
        <div role="alert">
          <Text as="p" type="secondary">
            {t("Email settings could not be loaded.")}
          </Text>
          <Button onClick={handleRetry} neutral>
            {t("Retry")}
          </Button>
        </div>
      );
    }

    return (
      <Text as="p" type="secondary" role="status">
        {t("Loading")}…
      </Text>
    );
  };

  return (
    <Scene title={t("Email")} icon={<EmailIcon />}>
      <Heading>{t("Email")}</Heading>
      <Text as="p" type="secondary">
        {t(
          "These settings are used to send all email. Incorrect settings can stop emails from being sent."
        )}
      </Text>
      {renderContent()}
    </Scene>
  );
}

type EmailSettingSource = "admin" | "environment";

type FieldKey = "host" | "port" | "fromEmail";

type FieldValues = Record<FieldKey, string>;

interface EmailSetting<T> {
  value: T | null;
  source: EmailSettingSource;
}

interface EmailSettingsState {
  version: string;
  settings: {
    host: EmailSetting<string>;
    port: EmailSetting<number>;
    fromEmail: EmailSetting<string>;
  };
  passwordSet: boolean;
  passwordSource: EmailSettingSource | null;
}

// A type alias rather than an interface so it is assignable to the JSON body
// that client.post accepts.
type EmailSettingsChanges = {
  host?: string;
  port?: number;
  fromEmail?: string;
};

interface EmailSettingsFormProps {
  /** The settings as last loaded from the server. */
  initialState: EmailSettingsState;
  /** Loads the latest settings from the server and replaces the form. */
  onReload: () => Promise<void>;
}

const FIELD_KEYS: FieldKey[] = ["host", "port", "fromEmail"];

function EmailSettingsForm({ initialState, onReload }: EmailSettingsFormProps) {
  const { t } = useTranslation();
  const { dialogs } = useStores();
  const [state, setState] = useState(initialState);
  const [values, setValues] = useState(() => toFieldValues(initialState));
  const [errors, setErrors] = useState<Partial<Record<FieldKey, string>>>({});
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState<string>();

  const savedValues = useMemo(() => toFieldValues(state), [state]);
  const changedKeys = FIELD_KEYS.filter(
    (key) => values[key] !== savedValues[key]
  );

  const handleChange = useCallback(
    (key: FieldKey) => (ev: React.ChangeEvent<HTMLInputElement>) => {
      const { value } = ev.target;
      setValues((prev) => ({ ...prev, [key]: value }));
    },
    []
  );

  const handleSubmit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (changedKeys.length === 0 || saving) {
      return;
    }

    const settings: EmailSettingsChanges = {};
    if (changedKeys.includes("host")) {
      settings.host = values.host;
    }
    if (changedKeys.includes("port")) {
      settings.port = Number(values.port);
    }
    if (changedKeys.includes("fromEmail")) {
      settings.fromEmail = values.fromEmail;
    }

    setSaving(true);
    try {
      const res: { data: EmailSettingsState } = await client.post(
        "/emailSettings.update",
        { version: state.version, settings }
      );
      setState(res.data);
      setValues(toFieldValues(res.data));
      setErrors({});
      toast.success(t("Settings saved"));
    } catch (err) {
      if (handleConflict(err)) {
        return;
      }
      const field = fieldForError(err);
      if (field) {
        setErrors({ [field]: errToString(err) });
      } else {
        toast.error(errToString(err));
      }
    } finally {
      setSaving(false);
    }
  };

  /** Shows the Reload message for a 409, returning whether it was one. */
  const handleConflict = (err: unknown) => {
    if (!(err instanceof ConflictError)) {
      return false;
    }
    setConflict(
      err.message ||
        t("These settings were changed elsewhere. Reload to see them.")
    );
    return true;
  };

  const resetToEnvironment = async (key: FieldKey) => {
    try {
      const res: { data: EmailSettingsState } = await client.post(
        "/emailSettings.reset",
        { version: state.version, key }
      );
      setState(res.data);
      // Only the reset field changes; other unsaved edits are kept.
      setValues((prev) => ({ ...prev, [key]: toFieldValues(res.data)[key] }));
      setErrors((prev) => ({ ...prev, [key]: undefined }));
      toast.success(t("Settings saved"));
    } catch (err) {
      if (!handleConflict(err)) {
        // ConfirmationDialog shows the error and stays open.
        throw err;
      }
    }
  };

  const handleUseEnvironment = (key: FieldKey, label: string) => {
    dialogs.openModal({
      title: t("Use environment value"),
      content: (
        <ConfirmationDialog
          onSubmit={() => resetToEnvironment(key)}
          submitText={t("Use environment value")}
          savingText={`${t("Saving")}…`}
        >
          {t(
            "{{ setting }} will use the value from the environment instead of the value set on this page.",
            { setting: label }
          )}
        </ConfirmationDialog>
      ),
    });
  };

  const fields = [
    { key: "host" as const, label: t("Host") },
    { key: "port" as const, label: t("Port"), inputMode: "numeric" as const },
    { key: "fromEmail" as const, label: t("From address") },
  ];

  return (
    <form onSubmit={handleSubmit}>
      {fields.map(({ key, label, inputMode }) => (
        <SettingRow
          key={key}
          name={key}
          label={label}
          description={sourceLabel(t, state.settings[key].source)}
        >
          {/* A plain block wrapper: directly in SettingRow's flex column the
              Input's wrapper collapses to zero height, so the input box
              overflows and covers the button below it. */}
          <div>
            <Input
              id={key}
              value={values[key]}
              onChange={handleChange(key)}
              inputMode={inputMode}
              error={errors[key]}
              aria-invalid={errors[key] ? true : undefined}
            />
            {state.settings[key].source === "admin" && (
              <Button
                type="button"
                onClick={() => handleUseEnvironment(key, label)}
                neutral
              >
                {t("Use environment value")}
              </Button>
            )}
          </div>
        </SettingRow>
      ))}
      <SettingRow
        name="password"
        label={t("Password")}
        description={sourceLabel(t, state.passwordSource)}
      >
        <output id="password">
          {state.passwordSet ? t("Set") : t("Not set")}
        </output>
      </SettingRow>
      {conflict && (
        <div role="alert">
          <Text as="p" type="secondary">
            {conflict}
          </Text>
          <Button type="button" onClick={onReload} neutral>
            {t("Reload")}
          </Button>
        </div>
      )}
      <Button type="submit" disabled={changedKeys.length === 0 || saving}>
        {saving ? `${t("Saving")}…` : t("Save")}
      </Button>
    </form>
  );
}

function toFieldValues(state: EmailSettingsState): FieldValues {
  const { host, port, fromEmail } = state.settings;
  return {
    host: host.value ?? "",
    port: port.value === null ? "" : String(port.value),
    fromEmail: fromEmail.value ?? "",
  };
}

function sourceLabel(t: TFunction, source: EmailSettingSource | null) {
  if (source === "admin") {
    return t("Set on admin page");
  }
  if (source === "environment") {
    return t("Set by environment");
  }
  return undefined;
}

/** Matches a 400 such as "Invalid value for port" to the field it names. */
function fieldForError(err: unknown): FieldKey | undefined {
  if (!(err instanceof BadRequestError)) {
    return undefined;
  }
  const match = /^Invalid value for (\w+)$/.exec(err.message);
  return FIELD_KEYS.find((key) => key === match?.[1]);
}

export default Email;
