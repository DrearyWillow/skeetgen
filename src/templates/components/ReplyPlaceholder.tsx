import type { JSXNode } from '@intrnl/jsx-to-string';

export interface ReplyPlaceholderProps {
	has_parent: boolean;
	children?: JSXNode;
}

/** Stands in for a reply that isn't there, so that the ones below it can still be shown */
function ReplyPlaceholder({ has_parent, children }: ReplyPlaceholderProps) {
	return (
		<div class="ReplyPost">
			<div class="ReplyPost__aside">
				<div class="ReplyPlaceholder__avatar"></div>
				<div class="ReplyPost__hasChildrenLine"></div>
				{has_parent ? <div class="ReplyPost__hasParentLine"></div> : null}
			</div>

			<div class="ReplyPost__main ReplyPlaceholder__text">{children}</div>
		</div>
	);
}

export default ReplyPlaceholder;
