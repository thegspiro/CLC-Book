// The few parts of citeproc that are used here. The package has no types of its own.
declare module "citeproc" {
  export interface XmlNode {
    name: string;
    attrs: Record<string, string>;
    children: (XmlNode | string)[];
  }
  export interface CitationItem {
    id: string;
    locator?: string;
    label?: string;
    prefix?: string;
    suffix?: string;
  }
  export interface Citation {
    citationID: string;
    citationItems: CitationItem[];
    properties: { noteIndex: number };
  }
  interface System {
    retrieveLocale: (language: string) => XmlNode;
    retrieveItem: (id: string) => object;
  }
  interface Disambiguation {
    names: number[];
    givens: number[][];
  }
  /** What citeproc holds while it tells the sources of one short form apart. */
  export interface TellingApart {
    /** Those still to be told apart, each list with its settings. */
    lists: [Disambiguation, unknown[]][];
    base: Disambiguation;
    betterbase: Disambiguation;
    clashes: number[];
    modeindex: number;
    gnameset: number;
    gname: number;
    initGivens: boolean;
    evalScan: (this: TellingApart, maxed: boolean) => void;
  }
  type ShortForm = (
    this: Engine,
    item: { id: string },
    disambig?: object | null,
    ...rest: unknown[]
  ) => string;
  export interface Engine {
    registry: { registry: Record<string, { disambig: Disambiguation }> };
    setOutputFormat(name: string): void;
    updateUncitedItems(ids: string[]): void;
    rebuildProcessorState(
      citations: Citation[],
      format: string,
      uncited: string[],
    ): [string, number, string][];
    makeBibliography(): [unknown, string[]] | false;
  }
  type Decoration =
    string | false | ((this: { system_id: string }, state: unknown, text: string) => string);
  type OutputFormat = Record<string, Decoration | ((text: string) => string)>;
  const CSL: {
    Engine: new (system: System, style: XmlNode, language: string, force: boolean) => Engine;
    Output: { Formats: Record<string, OutputFormat> };
    getAmbiguousCite: ShortForm;
    Disambiguation: { prototype: TellingApart };
    cloneAmbigConfig: (config: Disambiguation) => Disambiguation;
    parseXml: (xml: string) => XmlNode;
    debug: (message: string) => void;
  };
  export default CSL;
}
