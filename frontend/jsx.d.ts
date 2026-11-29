// @types/react 19 no longer declares the global JSX namespace, which the
// classic `jsx: "react"` transform (with Millennium's custom jsxFactory) still
// looks up. Re-export React's JSX types globally so elements, `key` and
// component props type-check.
import type { JSX as ReactJSX } from 'react';

declare global {
	namespace JSX {
		type ElementType = ReactJSX.ElementType;
		interface Element extends ReactJSX.Element {}
		interface ElementClass extends ReactJSX.ElementClass {}
		interface ElementAttributesProperty extends ReactJSX.ElementAttributesProperty {}
		interface ElementChildrenAttribute extends ReactJSX.ElementChildrenAttribute {}
		type LibraryManagedAttributes<C, P> = ReactJSX.LibraryManagedAttributes<C, P>;
		interface IntrinsicAttributes extends ReactJSX.IntrinsicAttributes {}
		interface IntrinsicClassAttributes<T> extends ReactJSX.IntrinsicClassAttributes<T> {}
		interface IntrinsicElements extends ReactJSX.IntrinsicElements {}
	}
}
