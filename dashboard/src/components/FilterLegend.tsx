// The legend under the Jobs page's filter box: every field, an example of each
// that adds itself to the box, and the three rules (commas, bars, !).

import { QUERY_FIELDS } from "../role-query";
import { Why } from "../ui";

export default function FilterLegend({ onExample }: { onExample: (example: string) => void }): JSX.Element {
  return (
    <Why label="How to filter">
      <p>
        Separate filters with commas; a role must pass all of them. Inside one filter, <code>|</code> means any of
        these, and <code>!</code> at the start leaves those out: <code>title:!senior</code>. Words with no field
        search the title, employer and location.
      </p>
      <table className="w-full text-left text-sm">
        <thead className="sr-only">
          <tr>
            <th scope="col">Example</th>
            <th scope="col">What it filters</th>
          </tr>
        </thead>
        <tbody>
          {QUERY_FIELDS.map((f) => (
            <tr key={f.field} className="align-top">
              <td className="whitespace-nowrap py-1 pr-3">
                <button
                  type="button"
                  onClick={() => onExample(f.example)}
                  title="Add this to the filter"
                  className="rounded-sm font-mono text-sm text-brand-700 underline decoration-brand-300 underline-offset-2 hover:text-brand-800"
                >
                  {f.example}
                </button>
              </td>
              <td className="py-1">{f.meaning}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        For example: <code>location:&lt;20km|unspecified|remote, fit:&gt;60, found:&lt;1w</code> is every role
        within 20 km, with no suburb named, or remote, scoring over 60, found in the last week.
      </p>
    </Why>
  );
}
