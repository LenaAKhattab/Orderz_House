import { useCurrencyDisplay } from "../../context/CurrencyDisplayContext";
import { writePreferredDisplayCurrency } from "../../utils/preferredDisplayCurrencyStorage";
import { displayCurrencyCopy, manualPreferenceOptions } from "../../constants/displayCurrencies";
import { useTranslation } from "../../i18n/LanguageProvider";

export default function PreferredDisplayCurrencySettings({ className = "" }) {
  const { preferred, refresh } = useCurrencyDisplay();
  const { locale } = useTranslation();
  const copy = displayCurrencyCopy(locale);

  return (
    <div className={className}>
      <label className="oh-account-label" htmlFor="preferred-display-currency">
        {copy.preferenceLabel}
      </label>
      <select
        id="preferred-display-currency"
        className="oh-account-input"
        value={preferred || "auto"}
        onChange={(e) => {
          writePreferredDisplayCurrency(e.target.value);
          refresh();
        }}
      >
        {manualPreferenceOptions(locale).map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
      <p className="oh-account-value" style={{ marginTop: 10, fontSize: "0.85rem", color: "#6b7280" }}>
        {copy.preferenceHint}
      </p>
      <p className="oh-account-value" style={{ marginTop: 6, fontSize: "0.82rem", color: "#6b7280" }}>
        {copy.officialCurrencyCopy} {copy.indicativeCopy}
      </p>
    </div>
  );
}
