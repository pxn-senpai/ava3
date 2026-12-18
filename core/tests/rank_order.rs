//! Checks the rank order the member list relies on: the snapshot sends groups highest
//! rank first, and a member belongs to their most important group, not their last one.

/// Groups as `sortGroupsByRank` orders them: bigger `sortId` first.
fn sorted(groups: &[(u64, i32)]) -> Vec<u64> {
	let mut out: Vec<(u64, i32)> = groups.to_vec();
	out.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
	out.into_iter().map(|(id, _)| id).collect()
}

/// The section a member goes to: the first of their groups in the sorted list.
fn best_group(sorted_ids: &[u64], member: &[u64]) -> Option<u64> {
	sorted_ids.iter().copied().find(|id| member.contains(id))
}

#[test]
fn a_member_belongs_to_their_highest_rank() {
	let groups = [(7, 70), (9, 5), (4, 20)]; // Admin, Guest, Moderator
	let order = sorted(&groups);
	assert_eq!(order, vec![7, 4, 9], "highest rank first");

	// Two ranks: the highest must win, whatever order the server sends them in.
	assert_eq!(best_group(&order, &[9, 7]), Some(7));
	assert_eq!(best_group(&order, &[7, 9]), Some(7));
	// One rank still lands in its own section.
	assert_eq!(best_group(&order, &[9]), Some(9));
	// A member with no known rank falls back to the online section.
	assert_eq!(best_group(&order, &[999]), None);
}
